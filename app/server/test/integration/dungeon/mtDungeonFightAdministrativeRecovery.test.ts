import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { type Prisma, Role } from '../../../../prisma/index.js';
import { prismaMtDungeonRunRepository } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { prepareMtDungeonFight, resolveMtDungeonFight } from '../../../src/Dungeon/Service/mtDungeonFight.service.js';
import {
	inspectMtDungeonFightRecovery,
	releaseUncertainMtDungeonFight
} from '../../../src/Dungeon/Service/mtDungeonFightRecovery.service.js';
import {
	prepareMtGuardianTrial,
	resolveMtGuardianTrial
} from '../../../src/Dungeon/Service/mtDungeonGuardianTrial.service.js';
import { assertMtDungeonEntry, getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import * as fightService from '../../../src/Fight/Service/fight.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const island = vi.hoisted(() => ({ enabled: true }));
vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return island.enabled ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const failure = vi.hoisted(() => ({ enabled: false, reached: false }));
const timings: { result: string; ms: number }[] = [];

vi.mock(import('../../../src/utils/database/userGameplayLock.js'), async original => {
	const real = await original();
	const wrapped: typeof real.withUserGameplayTransaction = (userId, callback, options) =>
		real.withUserGameplayTransaction(userId, tx => callback(injectFailure(tx)), options);
	return { ...real, withUserGameplayTransaction: wrapped };
});

function injectFailure(tx: Prisma.TransactionClient) {
	if (!failure.enabled) return tx;
	return new Proxy(tx, {
		get(target, prop) {
			if (prop !== 'mtDungeonRun') return Reflect.get(target, prop, target);
			const model = target.mtDungeonRun;
			return new Proxy(model, {
				get(delegate, method) {
					if (method !== 'deleteMany') return Reflect.get(delegate, method, delegate);
					return async (args: Prisma.MtDungeonRunDeleteManyArgs) => {
						const deleted = await delegate.deleteMany(args);
						if (deleted.count === 1) {
							failure.reached = true;
							throw new Error('J7.1-C rollback after actual cascade');
						}
						return deleted;
					};
				}
			});
		}
	});
}

beforeEach(async () => {
	island.enabled = true;
	failure.enabled = false;
	failure.reached = false;
	await cleanDatabase();
});
afterAll(() => console.info('J7.1-C recovery timings', JSON.stringify(timings)));

function scenarioPosition() {
	const archive = getMtDungeonArchive();
	// Only choose an actual original IScenario backed by DSKMonsters.
	const candidatesByMap = ['stepp', 'katak', 'mbegin', 'mquetz', 'mcuzco', 'labo'].flatMap(dungeonId => {
		const def = archive.definition(dungeonId);
		return def.stages.map((stage, index) => ({ def, stage, cfg: archive.configuration(`${dungeonId}_${index}`) }));
	});
	const match = candidatesByMap
		.map(({ stage, cfg }) => ({
			cfg,
			selected: cfg.map.levels.flatMap((level, l) =>
				level.rooms.flatMap(room => {
					const item = room.item;
					if (item?.kind !== 'IScenario') return [];
					const scenario = stage.scenarios[item.value];
					if (scenario?.kind.type !== 'monsters') return [];
					if (
						!scenario.kind.keys.length ||
						scenario.kind.keys.some(key => key === 'any' || !Object.hasOwn(monsterByKey, key))
					)
						return [];
					return [{ item, l }];
				})
			)[0]
		}))
		.find(entry => entry.selected !== undefined);
	if (!match?.selected) throw new Error('No supported original MT monster scenario available');
	const { cfg, selected } = match;
	const { item, l } = selected;
	const candidates = [
		{ x: item.x - 1, y: item.y, l },
		{ x: item.x + 1, y: item.y, l },
		{ x: item.x, y: item.y - 1, l },
		{ x: item.x, y: item.y + 1, l }
	];
	const from = candidates.find(p => cfg.map.levels[p.l]!.table[p.x]?.[p.y]);
	if (!from) throw new Error('Original MT monster scenario has no adjacent traversable cell');
	return { cfg, from, to: { x: item.x, y: item.y, l }, itemValue: item.value };
}

function guardianPosition() {
	const cfg = getMtDungeonArchive().configuration('mbegin_0');
	for (const [l, level] of cfg.map.levels.entries()) {
		for (const room of level.rooms) {
			const door = room.doors.find(door => door.up === null && door.key === null);
			if (!door) continue;
			const { x, y } = door;
			const from = [
				{ x: x - 1, y, l },
				{ x: x + 1, y, l },
				{ x, y: y - 1, l },
				{ x, y: y + 1, l }
			].find(p => level.table[p.x]?.[p.y]);
			if (from) return { cfg, from, to: { x, y, l }, itemValue: null };
		}
	}
	throw new Error('No archived guardian door');
}

const handlers = {
	scenario: { prepare: prepareMtDungeonFight, settle: resolveMtDungeonFight },
	guardian: { prepare: prepareMtGuardianTrial, settle: resolveMtGuardianTrial }
};
type Kind = keyof typeof handlers;

async function fixture(kind: Kind, status: string) {
	const { cfg, from, to, itemValue } = kind === 'guardian' ? guardianPosition() : scenarioPosition();
	const dungeonId = cfg.mapId.slice(0, cfg.mapId.lastIndexOf('_'));
	const definition = getMtDungeonArchive().definition(dungeonId);
	const placeId = Object.values(placeListv2).find(place => place.name === definition.enter.place)?.placeId;
	if (placeId === undefined) throw new Error('Unsupported dungeon entrance');
	const user = await createTestUser({ withTutorial: false });
	const admin = await createTestUser({ withTutorial: false, role: Role.ADMIN });
	const options = { userId: user.id, placeId, level: 4, canRename: false };
	const leader = await createTestDinoz(options);
	const follower = await createTestDinoz(options);
	await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: leader.id } });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	const session = createMtDungeonSession(cfg);
	session.revision = 1;
	session.position = from;
	session.flags = [
		(getMtFlagIndex(cfg.map, to.l, to.x, to.y) + 1) % (cfg.map.width * cfg.map.height * cfg.map.levels.length)
	];
	session.keys = [true];
	session.pending = { kind, from, to, flag: getMtFlagIndex(cfg.map, to.l, to.x, to.y), itemValue };
	session.locked = true;
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, session)).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	const { token } = await handlers[kind].prepare(identity, session.revision);
	const attempt = await prisma.mtDungeonFightAttempt.update({ where: { token }, data: { status } });
	return {
		cfg,
		dungeonId,
		user,
		admin,
		leader,
		follower,
		identity,
		session,
		run,
		token,
		attempt,
		settle: handlers[kind].settle
	};
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function applyPartialEvidence(f: Fixture) {
	await prisma.dinoz.update({ where: { id: f.leader.id }, data: { life: 81, experience: 12 } });
	await prisma.dinozStatus.create({ data: { dinozId: f.leader.id, statusId: DinozStatusId.WATER_CHARM } });
	await prisma.dinozCatch.create({ data: { dinozId: f.leader.id, monsterId: Monster.MINIMOUK, hp: 15 } });
	await prisma.userTracking.create({ data: { userId: f.user.id, stat: StatTracking.MERGUEZ, quantity: 1 } });
	await prisma.userItems.create({ data: { userId: f.user.id, itemId: Item.GOBLIN_MERGUEZ, quantity: 1 } });
}

async function economy(f: Fixture) {
	const userId = f.user.id;
	return {
		dinoz: await prisma.dinoz.findMany({
			where: { userId },
			orderBy: { id: 'asc' },
			include: { catches: true, status: true, items: true }
		}),
		inventory: await prisma.userItems.findMany({ where: { userId }, orderBy: { itemId: 'asc' } }),
		stats: await prisma.userTracking.findMany({ where: { userId }, orderBy: { stat: 'asc' } }),
		wallets: await prisma.userWallet.findMany({ where: { userId }, orderBy: { type: 'asc' } }),
		logs: await prisma.gameLog.count({ where: { userId } })
	};
}

async function evidence(f: Fixture) {
	return {
		economy: await economy(f),
		run: await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } }),
		attempts: await prisma.mtDungeonFightAttempt.findMany({ where: { runId: f.run.id }, orderBy: { revision: 'asc' } }),
		progress: await prisma.mtDungeonProgress.findFirst({ where: f.identity }),
		archive: await prisma.mtDungeonFightRecovery.findUnique({ where: { runId: f.run.id } }),
		receipts: await prisma.mtDungeonFightReceipt.count()
	};
}

async function requestFor(f: Fixture) {
	const view = await inspectMtDungeonFightRecovery(f.admin.id, f.run.id);
	expect(view.state).toBe('active');
	if (view.state !== 'active') throw new Error('Expected live inspection');
	return {
		view,
		request: {
			runId: f.run.id,
			attemptId: f.attempt.id,
			fingerprint: view.fingerprint,
			reason: 'Case review: release to verified entrance'
		}
	};
}

describe.each(['scenario', 'guardian'] as const)('%s compatibility and recovery', kind => {
	it('settles a prepared attempt and preserves its new receipt', async () => {
		const f = await fixture(kind, 'PREPARED');
		const { view } = await requestFor(f);
		expect(view.attempts[0]).toMatchObject({ classification: 'prepared-needs-live-validation', canRelease: false });
		const result = await f.settle(f.identity, f.token);
		const snapshot = await evidence(f);
		expect(snapshot.receipts).toBe(1);
		expect(await f.settle(f.identity, f.token)).toEqual(result);
		expect(await evidence(f)).toEqual(snapshot);
	});

	it('retains an original sparse result without certification or new rewards', async () => {
		const f = await fixture(kind, 'COMPLETED');
		const result = { result: true, dungeonReturn: { leaderDinozId: f.leader.id, mapId: f.run.mapId } };
		await prisma.mtDungeonFightAttempt.update({ where: { id: f.attempt.id }, data: { result } });
		const snapshot = await evidence(f);
		const { view, request } = await requestFor(f);
		expect(view.attempts[0]).toMatchObject({ classification: 'stored-legacy-result', canRelease: false });
		await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'review-required' });
		await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toMatchObject({ code: 'unsafe-release' });
		expect(await evidence(f)).toEqual(snapshot);
	});

	it.each([
		['PROCESSING', false],
		['PROCESSING', true],
		['REVIEW', true]
	] as const)('archives %s (partial effects=%s) without settling or changing resources', async (status, partial) => {
		const f = await fixture(kind, status);
		if (partial) await applyPartialEvidence(f);
		const before = await evidence(f);
		const { view, request } = await requestFor(f);
		expect(view.attempts[0]).toMatchObject({ status, classification: 'indeterminate', canRelease: true });
		expect(view.currentParty.map(dinoz => dinoz.id)).toEqual([f.leader.id, f.follower.id]);
		expect(JSON.stringify(view)).not.toContain(f.token);
		expect(await evidence(f)).toEqual(before);
		await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({
			code: status === 'PROCESSING' ? 'already-processing' : 'review-required'
		});
		expect(await evidence(f)).toEqual(before);
		const start = performance.now();
		expect(await releaseUncertainMtDungeonFight(f.admin.id, request)).toMatchObject({ status: 'applied' });
		timings.push({ result: kind + ' ' + status + ' release', ms: Math.round(performance.now() - start) });
		const after = await evidence(f);
		expect(after.economy).toEqual(before.economy);
		expect(after.run).toBeNull();
		expect(after.attempts).toHaveLength(0);
		expect(after.receipts).toBe(0);
		expect(after.progress?.stageStates).toEqual({
			[f.run.mapId]: { keys: f.session.keys, flags: f.session.flags, fog: f.session.fog }
		});
		expect(after.archive?.operatorId).toBe(f.admin.id);
		expect(after.archive?.reason).toBe(request.reason);
		expect(after.archive?.attemptId).toBe(f.attempt.id);
		const original = after.archive?.evidence as { run: { revision: number }; attempts: unknown[] };
		expect(original.run).toEqual(
			JSON.parse(
				JSON.stringify({
					...before.run,
					fog: before.run?.fog ? [...before.run.fog] : null
				})
			)
		);
		expect(original.attempts).toEqual(JSON.parse(JSON.stringify(before.attempts)));
		expect(await releaseUncertainMtDungeonFight(f.admin.id, request)).toMatchObject({ status: 'already-applied' });
		await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'review-required' });
		expect(await evidence(f)).toEqual(after);
		const other = await createTestDinoz({ userId: f.user.id, placeId: f.leader.placeId, canRename: false });
		await expect(
			assertMtDungeonEntry(getMtDungeonArchive(), { ...f.identity, leaderDinozId: other.id }, f.dungeonId + '_0')
		).rejects.toMatchObject({ reason: 'fight-recovery-required' });
	});
});

it('refuses inconsistent bindings and authorization, with no edits', async () => {
	const f = await fixture('scenario', 'REVIEW');
	await prisma.mtDungeonFightAttempt.update({ where: { id: f.attempt.id }, data: { pendingJson: '{}' } });
	const initial = await evidence(f);
	const { view, request } = await requestFor(f);
	expect(view.attempts[0]).toMatchObject({ classification: 'indeterminate', canRelease: false });
	await expect(inspectMtDungeonFightRecovery(f.user.id, f.run.id)).rejects.toMatchObject({ code: 'forbidden' });
	await expect(releaseUncertainMtDungeonFight(f.user.id, request)).rejects.toMatchObject({ code: 'forbidden' });
	await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toMatchObject({ code: 'unsafe-release' });
	expect(await evidence(f)).toEqual(initial);
});

it('refuses a receipt that contradicts the status of an uncertain attempt', async () => {
	const f = await fixture('scenario', 'REVIEW');
	// An incompatible fixture, not a receipt that the production transaction can generate.
	const receipt = await prisma.mtDungeonFightReceipt.create({
		data: {
			...f.identity,
			attemptId: f.attempt.id,
			token: f.token,
			runId: f.run.id,
			scenarioIndex: f.attempt.scenarioIndex,
			result: { result: true, dungeonReturn: { leaderDinozId: f.leader.id, mapId: f.run.mapId } }
		}
	});
	const before = await evidence(f);
	const { view, request } = await requestFor(f);
	expect(view.attempts[0]).toMatchObject({ classification: 'inconsistent-receipt', canRelease: false });
	await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toMatchObject({ code: 'unsafe-release' });
	expect(await evidence(f)).toEqual(before);
	expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: f.token } })).toEqual(receipt);
});

it('distinguishes a malformed durable result from a verified receipt in administrative inspection', async () => {
	const f = await fixture('scenario', 'COMPLETED');
	const receipt = await prisma.mtDungeonFightReceipt.create({
		data: {
			...f.identity,
			attemptId: f.attempt.id,
			token: f.token,
			runId: f.run.id,
			scenarioIndex: f.attempt.scenarioIndex,
			result: { result: true, dungeonReturn: { leaderDinozId: f.leader.id, mapId: f.run.mapId } }
		}
	});
	const before = await evidence(f);
	const { view } = await requestFor(f);
	expect(view.attempts[0]).toMatchObject({ classification: 'malformed-receipt', canRelease: false });
	await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'review-required' });
	expect(await evidence(f)).toEqual(before);
	expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: f.token } })).toEqual(receipt);
});

it('keeps reentry blocked despite a genuine receipt for an earlier attempt of the same run', async () => {
	const f = await fixture('scenario', 'PREPARED');
	const calculate = fightService.calculateFightVsMonsters;
	// Select a nonterminal result deterministically; the production transaction writes the receipt.
	const controlled = vi.spyOn(fightService, 'calculateFightVsMonsters').mockImplementation((...args) => {
		const result = calculate(...args);
		return {
			...result,
			outcome: FightOutcome.DefenderWin,
			attackers: result.attackers.map(attacker => ({ ...attacker, hpLost: 1 }))
		};
	});
	const result = await f.settle(f.identity, f.token);
	controlled.mockRestore();
	const original = await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: f.token } });
	expect(original).toMatchObject({ attemptId: f.attempt.id, runId: f.run.id, result });

	const session = await prismaMtDungeonRunRepository.load(f.identity);
	if (!session) throw new Error('Expected the nonterminal session to survive');
	const revision = session.revision + 1;
	expect(
		await prismaMtDungeonRunRepository.compareAndSwap(f.identity, session.revision, {
			...session,
			revision,
			pending: f.session.pending,
			locked: true
		})
	).toBe(true);
	await prisma.dinoz.updateMany({ where: { userId: f.user.id }, data: { fight: true } });
	const { token } = await prepareMtDungeonFight(f.identity, revision);
	const attempt = await prisma.mtDungeonFightAttempt.update({ where: { token }, data: { status: 'REVIEW' } });
	const uncertain = { ...f, attempt, token };
	const { view, request } = await requestFor(uncertain);
	expect(view.attempts).toEqual([
		expect.objectContaining({ id: original.attemptId, classification: 'atomic-receipt', canRelease: false }),
		expect.objectContaining({ id: attempt.id, classification: 'indeterminate', canRelease: true })
	]);
	const before = await economy(f);
	expect(await releaseUncertainMtDungeonFight(f.admin.id, request)).toMatchObject({ status: 'applied' });
	const archived = await evidence(f);
	expect(archived.economy).toEqual(before);
	expect(archived.archive?.attemptId).toBe(attempt.id);
	expect(archived.receipts).toBe(1);
	expect(await f.settle(f.identity, f.token)).toEqual(result);
	await expect(f.settle(f.identity, token)).rejects.toMatchObject({ code: 'review-required' });
	await expect(assertMtDungeonEntry(getMtDungeonArchive(), f.identity, f.dungeonId + '_0')).rejects.toMatchObject({
		reason: 'fight-recovery-required'
	});
	expect(await evidence(f)).toEqual(archived);
	expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: f.token } })).toEqual(original);
});

it('keeps both runs intact when a second leader has an active expedition in the same dungeon', async () => {
	const f = await fixture('scenario', 'REVIEW');
	const other = await createTestDinoz({ userId: f.user.id, placeId: f.leader.placeId, canRename: false });
	const identity = { userId: f.user.id, leaderDinozId: other.id };
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, createMtDungeonSession(f.cfg))).toBe(true);
	const sibling = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	const { view, request } = await requestFor(f);
	expect(view.attempts[0]?.canRelease).toBe(false);
	const before = await evidence(f);
	await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toMatchObject({ code: 'unsafe-release' });
	expect(await evidence(f)).toEqual(before);
	expect(await prisma.mtDungeonRun.findUnique({ where: { id: sibling.id } })).toEqual(sibling);
});

it('blocks a release if the inspected evidence changed', async () => {
	const f = await fixture('scenario', 'PROCESSING');
	const { request } = await requestFor(f);
	await applyPartialEvidence(f);
	const before = await evidence(f);
	await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toMatchObject({ code: 'conflict' });
	expect(await evidence(f)).toEqual(before);
});

it('rejects a live checkpoint that would erase a previously persisted discovery', async () => {
	const f = await fixture('scenario', 'REVIEW');
	await prisma.mtDungeonProgress.create({
		data: {
			...f.identity,
			dungeonId: f.dungeonId,
			stageStates: { [f.run.mapId]: { keys: [true, true], flags: f.session.flags, fog: f.session.fog } }
		}
	});
	const before = await evidence(f);
	const { view, request } = await requestFor(f);
	expect(view.attempts[0]?.canRelease).toBe(false);
	await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toMatchObject({ code: 'unsafe-release' });
	expect(await evidence(f)).toEqual(before);
});

it('rolls back the archive, discoveries and cascade, then resolves concurrent repetitions once while suspended', async () => {
	const f = await fixture('guardian', 'REVIEW');
	island.enabled = false;
	await applyPartialEvidence(f);
	const before = await evidence(f);
	const { request } = await requestFor(f);
	failure.enabled = true;
	const rollbackStart = performance.now();
	try {
		await expect(releaseUncertainMtDungeonFight(f.admin.id, request)).rejects.toThrow('rollback after actual cascade');
		expect(failure.reached).toBe(true);
	} finally {
		failure.enabled = false;
		timings.push({ result: 'rollback after cascade', ms: Math.round(performance.now() - rollbackStart) });
	}
	expect(await evidence(f)).toEqual(before);
	const start = performance.now();
	const results = await Promise.all([
		releaseUncertainMtDungeonFight(f.admin.id, request),
		releaseUncertainMtDungeonFight(f.admin.id, request)
	]);
	timings.push({ result: 'concurrent release', ms: Math.round(performance.now() - start) });
	expect(results.map(result => result.status).sort()).toEqual(['already-applied', 'applied']);
	const after = await evidence(f);
	expect(after.economy).toEqual(before.economy);
	expect(await prisma.mtDungeonFightRecovery.count()).toBe(1);
	await expect(
		releaseUncertainMtDungeonFight(f.admin.id, { ...request, reason: 'Different operation' })
	).rejects.toMatchObject({ code: 'conflict' });
	expect(await evidence(f)).toEqual(after);
});

it('preserves and replays a separate legacy COMPLETED result through a fresh process after release', async () => {
	const f = await fixture('scenario', 'REVIEW');
	const legacyResult = {
		fighters: [],
		history: [],
		hpLost: [],
		itemsUsed: [],
		result: false,
		levelUp: false,
		place: f.leader.placeId,
		totalHpLost: 0,
		goldEarned: 0,
		xpEarned: 0
	};
	const { mapId, monsterKeys, scenarioIndex, pendingJson, fightSeed } = f.attempt;
	const previous = await prisma.mtDungeonFightAttempt.create({
		data: {
			runId: f.run.id,
			mapId,
			monsterKeys,
			scenarioIndex,
			pendingJson,
			fightSeed,
			revision: 0,
			status: 'COMPLETED',
			result: legacyResult
		}
	});
	const { request } = await requestFor(f);
	await releaseUncertainMtDungeonFight(f.admin.id, request);
	const snapshot = await evidence(f);
	expect(snapshot.receipts).toBe(0);
	const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
	const script = [
		'import { assertTestDatabase } from ' + moduleUrl('test/helpers/assert-test-database.ts'),
		'import { prisma } from ' + moduleUrl('src/prisma.ts'),
		'import { resolveMtDungeonFight } from ' + moduleUrl('src/Dungeon/Service/mtDungeonFight.service.ts'),
		'try { await assertTestDatabase(); const result = await resolveMtDungeonFight(JSON.parse(process.env.J71C_IDENTITY), process.env.J71C_TOKEN);',
		'console.log("J71C_ARCHIVE " + JSON.stringify(result)); } finally { await prisma.$disconnect(); }'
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
		{ env: { ...process.env, J71C_IDENTITY: JSON.stringify(f.identity), J71C_TOKEN: previous.token }, timeout: 15_000 }
	);
	const output = stdout.split(/\r?\n/).find(line => line.startsWith('J71C_ARCHIVE '));
	expect(output && JSON.parse(output.slice('J71C_ARCHIVE '.length))).toEqual(legacyResult);
	await expect(f.settle({ ...f.identity, userId: f.admin.id }, previous.token)).rejects.toMatchObject({
		code: 'not-found'
	});
	await expect(resolveMtGuardianTrial(f.identity, previous.token)).rejects.toMatchObject({ code: 'not-found' });
	expect(await evidence(f)).toEqual(snapshot);
}, 25_000);

it('serves inspection and release only to authenticated administrators', async () => {
	const f = await fixture('scenario', 'REVIEW');
	const server = await buildServer({ startBackgroundJobs: false });
	try {
		await server.ready();
		const url = '/api/admin/mt-fight-recovery/' + f.run.id;
		const admin = { cookie: createAuthCookie(server, f.admin) };
		const player = { cookie: createAuthCookie(server, f.user) };
		expect((await server.inject({ method: 'GET', url })).statusCode).toBe(401);
		expect((await server.inject({ method: 'GET', url, headers: player })).statusCode).toBe(403);
		const viewed = await server.inject({ method: 'GET', url, headers: admin });
		expect(viewed.statusCode, viewed.body).toBe(200);
		const payload = { fingerprint: viewed.json().fingerprint, attemptId: f.attempt.id, reason: 'Authenticated review' };
		expect((await server.inject({ method: 'POST', url: url + '/release', headers: player, payload })).statusCode).toBe(
			403
		);
		const released = await server.inject({ method: 'POST', url: url + '/release', headers: admin, payload });
		expect(released.statusCode, released.body).toBe(200);
		const archived = await server.inject({ method: 'GET', url, headers: admin });
		expect(archived.json()).toMatchObject({ state: 'released', operatorId: f.admin.id, reason: payload.reason });
		expect(archived.body).not.toContain(f.token);
	} finally {
		await server.close();
	}
}, 25_000);
