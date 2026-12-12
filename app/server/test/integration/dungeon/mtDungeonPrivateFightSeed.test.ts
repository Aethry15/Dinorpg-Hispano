import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { Prisma } from '../../../../prisma/index.js';
import { getDinozFightDataRequest } from '../../../src/Dinoz/Controller/getDinozFight.controller.js';
import { mtDungeonRunData } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { resolveMtGuardianTrial } from '../../../src/Dungeon/Service/mtDungeonGuardianTrial.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import * as fightService from '../../../src/Fight/Service/fight.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const dungeonIds = ['stepp', 'katak', 'labo'];
const monstersByKey = monsterByKey as Readonly<Record<string, MonsterFiche | undefined>>;

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return Object.fromEntries(
			Object.keys(record)
				.sort()
				.map(key => [key, canonicalize(record[key])])
		);
	}
	return value;
}

const hashHistory = (history: unknown) =>
	createHash('sha256')
		.update(JSON.stringify(canonicalize(history)))
		.digest('hex');
let server: FastifyInstance;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => cleanDatabase());
afterAll(async () => server?.close());

function originalGuardian(dungeonId: string) {
	const archive = getMtDungeonArchive();
	const definition = archive.definition(dungeonId);
	const entrance = Object.values(placeListv2).find(place => place.name === definition.enter.place);
	if (!entrance) throw new Error('Missing original dungeon entrance');
	for (const [stageIndex, stage] of definition.stages.entries()) {
		expect(stage.scenarios.some(scenario => scenario.kind.type === 'monsters')).toBe(false);
		const config = archive.configuration(dungeonId + '_' + stageIndex);
		for (const [l, level] of config.map.levels.entries()) {
			for (const room of level.rooms) {
				const door = room.doors.find(candidate => candidate.up === null && candidate.key === null);
				if (!door) continue;
				const { x, y } = door;
				const from = [
					{ x: x - 1, y, l },
					{ x: x + 1, y, l },
					{ x, y: y - 1, l },
					{ x, y: y + 1, l }
				].find(position => level.table[position.x]?.[position.y]);
				if (from) return { config, entrance, from, to: { x, y, l } };
			}
		}
	}
	throw new Error('Missing original guardian door');
}

async function fixture(dungeonId: string) {
	const { config, entrance, from, to } = originalGuardian(dungeonId);
	const user = await createTestUser({ withTutorial: false });
	const leader = await createTestDinoz({ userId: user.id, placeId: entrance.placeId, level: 25, canRename: false });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	const session = createMtDungeonSession(config);
	session.position = from;
	session.pending = { kind: 'guardian', from, to, itemValue: null, flag: getMtFlagIndex(config.map, to.l, to.x, to.y) };
	session.locked = true;
	const run = await prisma.mtDungeonRun.create({ data: { ...identity, ...mtDungeonRunData(session) } });
	const endpoint = '/api/dungeon/mt/' + leader.id;
	const post = (suffix: string, payload: object) =>
		server.inject({
			method: 'POST',
			url: endpoint + suffix,
			headers: { cookie: createAuthCookie(server, user) },
			payload
		});
	return {
		identity,
		leader,
		run,
		entrance,
		prepare: () => post('/guardian/fight/prepare', { revision: run.revision }),
		resolve: (token: string) => post('/guardian/fight/resolve', { token }),
		prepareScenario: () => post('/fight/prepare', { revision: run.revision })
	};
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function readToken(response: Awaited<ReturnType<Fixture['prepare']>>) {
	expect(response.statusCode).toBe(200);
	expect(response.headers['cache-control']).toBe('private, no-store');
	const body = response.json<{ token: string }>();
	expect(Object.keys(body)).toEqual(['token']);
	return body.token;
}

function attemptFor(f: Fixture) {
	return prisma.mtDungeonFightAttempt.findUniqueOrThrow({
		where: { runId_revision: { runId: f.run.id, revision: f.run.revision } }
	});
}

async function snapshot(f: Fixture) {
	const { userId, leaderDinozId } = f.identity;
	return {
		wallets: await prisma.userWallet.findMany({ where: { userId }, orderBy: { type: 'asc' } }),
		party: await prisma.dinoz.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
		items: await prisma.userItems.findMany({ where: { userId }, orderBy: { itemId: 'asc' } }),
		run: await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } }),
		progress: await prisma.mtDungeonProgress.findMany({ where: { userId, leaderDinozId } }),
		receipts: await prisma.mtDungeonFightReceipt.findMany({ where: { runId: f.run.id } })
	};
}

async function resolveInFreshProcess(f: Fixture, token: string) {
	const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
	const script = [
		'import { createHash } from "node:crypto";',
		'import { assertTestDatabase } from ' + moduleUrl('test/helpers/assert-test-database.ts') + ';',
		'import { prisma } from ' + moduleUrl('src/prisma.ts') + ';',
		'import { prepareMtGuardianTrial, resolveMtGuardianTrial } from ' +
			moduleUrl('src/Dungeon/Service/mtDungeonGuardianTrial.service.ts') +
			';',
		'try {',
		'await assertTestDatabase();',
		'const input = JSON.parse(process.env.J15B_GUARDIAN_INPUT);',
		'const prepared = await prepareMtGuardianTrial(input.identity, input.revision);',
		'if (prepared.token !== input.token) throw new Error("Unexpected replacement preparation");',
		'const result = await resolveMtGuardianTrial(input.identity, input.token);',
		canonicalize.toString(),
		'const digest = createHash("sha256").update(JSON.stringify(canonicalize(result.history))).digest("hex");',
		'console.log("J15B_HISTORY " + digest);',
		'} finally { await prisma.$disconnect(); }'
	].join('\n');
	const { stdout } = await promisify(execFile)(
		process.execPath,
		[
			'--import',
			pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,
			'--input-type=module',
			'--eval',
			script
		],
		{
			env: {
				...process.env,
				J15B_GUARDIAN_INPUT: JSON.stringify({ identity: f.identity, revision: f.run.revision, token })
			},
			timeout: 15_000
		}
	);
	const line = stdout.split(/\r?\n/).find(line => line.startsWith('J15B_HISTORY '));
	return line?.slice('J15B_HISTORY '.length);
}

it('recovers only a confirmed MT receipt by exact token and leaves pending attempts untouched', async () => {
	const f = await fixture('stepp');
	const owner = await prisma.user.findUniqueOrThrow({ where: { id: f.identity.userId } });
	const outsider = await createTestUser({ withTutorial: false });
	const read = (operationId: string, kind = 'guardian', user = owner) =>
		server.inject({
			method: 'POST',
			url: '/api/fight/receipt',
			headers: { cookie: createAuthCookie(server, user) },
			payload: { kind, operationId, dinozId: f.leader.id }
		});
	const token = readToken(await f.prepare());
	const prepared = await attemptFor(f);
	const before = await snapshot(f);
	const notConfirmed = await read(token);
	expect(notConfirmed.statusCode).toBe(409);
	expect(notConfirmed.json()).toMatchObject({ code: 'fightOperationUnconfirmed' });
	expect(await attemptFor(f)).toEqual(prepared);
	expect(await snapshot(f)).toEqual(before);
	const result = await f.resolve(token);
	expect(result.statusCode).toBe(200);
	const after = await snapshot(f);
	const receipt = await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token } });
	const [replay, duplicate] = await Promise.all([read(token), read(token)]);
	for (const response of [replay, duplicate]) {
		expect(response.statusCode).toBe(200);
		expect(response.headers['cache-control']).toBe('private, no-store');
		expect(response.json()).toEqual(result.json());
		expect(response.body.includes(prepared.fightSeed)).toBe(false);
	}
	const denied = await read(token, 'guardian', outsider);
	const wrongKind = await read(token, 'scenario');
	expect(denied.statusCode).toBe(409);
	expect(wrongKind.statusCode).toBe(409);
	expect(denied.json()).toEqual(notConfirmed.json());
	expect(wrongKind.json()).toEqual(notConfirmed.json());
	expect(await snapshot(f)).toEqual(after);
	expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token } })).toEqual(receipt);

	const inconsistent = await fixture('labo');
	const otherToken = readToken(await inconsistent.prepare());
	const badReceipt = await prisma.mtDungeonFightReceipt.create({
		data: {
			attemptId: randomUUID(),
			token: otherToken,
			userId: inconsistent.identity.userId,
			leaderDinozId: inconsistent.leader.id,
			runId: inconsistent.run.id,
			scenarioIndex: prepared.scenarioIndex,
			result: {
				...result.json(),
				dungeonReturn: { leaderDinozId: inconsistent.leader.id, mapId: inconsistent.run.mapId }
			}
		}
	});
	const ownerOfInconsistent = await prisma.user.findUniqueOrThrow({ where: { id: inconsistent.identity.userId } });
	const beforeReview = await snapshot(inconsistent);
	const review = await server.inject({
		method: 'POST',
		url: '/api/fight/receipt',
		headers: { cookie: createAuthCookie(server, ownerOfInconsistent) },
		payload: { kind: 'guardian', dinozId: inconsistent.leader.id, operationId: otherToken }
	});
	expect(review.statusCode).toBe(409);
	expect(review.json()).toMatchObject({ code: 'fightReceiptReviewRequired' });
	expect(await snapshot(inconsistent)).toEqual(beforeReview);
	expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: otherToken } })).toEqual(badReceipt);
});

it.each(dungeonIds)(
	'persists a private %s guardian preparation through concurrent requests and a fresh process',
	async dungeonId => {
		const f = await fixture(dungeonId);
		const before = await snapshot(f);
		const wrongKind = await f.prepareScenario();
		expect(wrongKind.statusCode).toBe(422);
		expect(wrongKind.json()).toEqual({ code: 'unsupported-guardian' });
		const [first, second] = await Promise.all([f.prepare(), f.prepare()]);
		const token = readToken(first);
		expect(readToken(second)).toBe(token);
		const attempt = await attemptFor(f);
		expect(attempt.atomicPreparationVersion).toBe(2);
		expect(/^[a-f0-9]{64}$/.test(attempt.fightSeed) && attempt.fightSeed !== token).toBe(true);
		expect(await prisma.mtDungeonFightAttempt.count({ where: { runId: f.run.id } })).toBe(1);
		expect(await snapshot(f)).toEqual(before);

		const user = await getDinozFightDataRequest(f.leader.id, f.identity.userId);
		if (!user) throw new Error('Missing prepared combat profile');
		const roster = attempt.monsterKeys.map(key => {
			const monster = monstersByKey[key];
			if (!monster) throw new Error('Unexpected guardian roster');
			return monster;
		});
		const expected = fightService.calculateFightVsMonsters(
			user.dinoz,
			user,
			f.entrance.placeId,
			roster,
			attempt.fightSeed
		);
		const restartedHistory = await resolveInFreshProcess(f, token);
		expect(restartedHistory).toBe(hashHistory(expected.steps));

		const settled = await snapshot(f);
		expect(settled.receipts).toHaveLength(1);
		expect(settled.party[0]?.fight).toBe(false);
		expect(settled.wallets).toEqual(before.wallets);
		const [replay, duplicate] = await Promise.all([f.resolve(token), f.resolve(token)]);
		expect(replay.statusCode).toBe(200);
		expect(duplicate.statusCode).toBe(200);
		expect(duplicate.json()).toEqual(replay.json());
		expect(hashHistory(replay.json().history)).toBe(restartedHistory);
		expect(replay.body.includes(attempt.fightSeed)).toBe(false);
		expect(/"(?:fightSeed|randomSeed|atomicPreparationVersion|pendingJson|monsterKeys)"\s*:/.test(replay.body)).toBe(
			false
		);
		expect(await snapshot(f)).toEqual(settled);
	},
	30_000
);

it.each(dungeonIds)('preserves valid historical %s preparation and replays its result once', async dungeonId => {
	const f = await fixture(dungeonId);
	const token = readToken(await f.prepare());
	const legacy = await prisma.mtDungeonFightAttempt.update({
		where: { token },
		data: { atomicPreparationVersion: null, fightSeed: token }
	});
	const before = await snapshot(f);
	expect(readToken(await f.prepare())).toBe(token);
	expect(await attemptFor(f)).toEqual(legacy);
	expect(await snapshot(f)).toEqual(before);

	const [first, duplicate] = await Promise.all([f.resolve(token), f.resolve(token)]);
	expect(first.statusCode).toBe(200);
	expect(duplicate.statusCode).toBe(200);
	expect(duplicate.json()).toEqual(first.json());
	const settled = await snapshot(f);
	expect(settled.receipts).toHaveLength(1);
	expect(settled.wallets).toEqual(before.wallets);
	expect((await f.resolve(token)).json()).toEqual(first.json());
	expect(await snapshot(f)).toEqual(settled);
});

it.each(dungeonIds)('keeps indeterminate %s preparations unchanged and blocked', async dungeonId => {
	const f = await fixture(dungeonId);
	const token = readToken(await f.prepare());
	const privateAttempt = await attemptFor(f);
	const states = [
		{ atomicPreparationVersion: 2, fightSeed: token },
		{ atomicPreparationVersion: null, fightSeed: privateAttempt.fightSeed },
		{ atomicPreparationVersion: 1, fightSeed: token },
		{ atomicPreparationVersion: 99, fightSeed: privateAttempt.fightSeed },
		{ atomicPreparationVersion: null, fightSeed: token, result: Prisma.JsonNull },
		{ atomicPreparationVersion: null, fightSeed: token, result: { priorOutcome: true } }
	];
	for (const data of states) {
		const inconsistent = await prisma.mtDungeonFightAttempt.update({ where: { token }, data });
		const before = await snapshot(f);
		const [prepare, settle] = await Promise.all([f.prepare(), f.resolve(token)]);
		for (const response of [prepare, settle]) {
			expect(response.statusCode).toBe(409);
			expect(response.json()).toEqual({ code: 'review-required' });
		}
		expect(await attemptFor(f)).toEqual(inconsistent);
		expect(await snapshot(f)).toEqual(before);
	}
});

it('omits the private seed from MT reward validation errors and rolls back settlement', async () => {
	const f = await fixture('stepp');
	const token = readToken(await f.prepare());
	const attempt = await attemptFor(f);
	const before = await snapshot(f);
	const calculate = fightService.calculateFightVsMonsters;
	vi.spyOn(fightService, 'calculateFightVsMonsters').mockImplementation((...args) => {
		expect(args[6]?.privateFightSeed).toBe(true);
		const result = calculate(...args);
		return { ...result, attackers: result.attackers.map(attacker => ({ ...attacker, hpLost: -1 })) };
	});
	await expect(resolveMtGuardianTrial(f.identity, token)).rejects.toSatisfy((error: unknown) => {
		return (
			error instanceof Error &&
			error.message.includes('Invalid fight HP loss') &&
			error.message.includes('"hpLost":"-1"') &&
			!error.message.includes('"seed"') &&
			!error.message.includes(attempt.fightSeed)
		);
	});
	expect(await snapshot(f)).toEqual(before);
	expect(await attemptFor(f)).toEqual(attempt);
});
