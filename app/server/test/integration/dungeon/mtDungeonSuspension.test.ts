import { randomUUID } from 'node:crypto';

import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { applyMtDungeonCommandBatch, createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { Prisma } from '../../../../prisma/index.js';
import {
	mtDungeonRunData,
	prismaMtDungeonRunRepository
} from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { startQueued, withAdvisoryBarrier } from '../../helpers/advisoryLockBarrier.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const flags = vi.hoisted(() => ({ enabled: false, failExit: false, reachedDelete: false }));
vi.mock(import('../../../src/utils/database/userGameplayLock.js'), async original => {
	const locks = await original();
	const wrap: typeof locks.withUserGameplayTransaction = (userId, operation, options) =>
		locks.withUserGameplayTransaction(userId, tx => operation(flags.failExit ? injectExitFailure(tx) : tx), options);
	return { ...locks, withUserGameplayTransaction: wrap };
});

function injectExitFailure(tx: Prisma.TransactionClient): Prisma.TransactionClient {
	return new Proxy(tx, {
		get(target, key) {
			const delegate = Reflect.get(target, key, target);
			if (key !== 'mtDungeonRun') return delegate;
			return new Proxy(tx.mtDungeonRun, {
				get(model, method) {
					if (method !== 'deleteMany') return Reflect.get(model, method, model);
					return async (args: Prisma.MtDungeonRunDeleteManyArgs) => {
						const result = await model.deleteMany(args);
						if (result.count === 1) {
							flags.reachedDelete = true;
							throw new Error('Injected J7.2-C failure after cascade');
						}
						return result;
					};
				}
			});
		}
	});
}
vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return flags.enabled ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});
const island = ['mbegin', 'mquetz', 'mcuzco'] as const;
const other = ['stepp', 'katak', 'labo'] as const;
const directions = [
	[1, 0],
	[-1, 0],
	[0, 1],
	[0, -1]
] as const;
const archive = getMtDungeonArchive();
type Target = 'guardian' | 'scenario' | 'object' | 'gold' | 'key' | 'door' | 'heal' | 'start';

let server: FastifyInstance;
beforeAll(async () => {
	vi.stubEnv('NODE_ENV', 'development');
	try {
		server = await buildServer({ startBackgroundJobs: false });
		await server.ready();
	} finally {
		vi.unstubAllEnvs();
	}
});
afterAll(async () => server.close());
beforeEach(async () => {
	flags.enabled = false;
	flags.failExit = false;
	flags.reachedDelete = false;
	await cleanDatabase();
});

function dungeonFixture(dungeonId: string, target: Target) {
	const definition = archive.definition(dungeonId);
	for (const [stage, data] of definition.stages.entries()) {
		const cfg = archive.configuration(`${dungeonId}_${stage}`);
		if (target === 'start') return { cfg, session: createMtDungeonSession(cfg), command: null };
		for (const [l, level] of cfg.map.levels.entries()) {
			for (const room of level.rooms) {
				const item = room.item;
				const scenario = item?.kind === 'IScenario' ? data.scenarios[item.value] : undefined;
				const point =
					target === 'guardian'
						? room.doors.find(door => door.up === null && door.key === null)
						: target === 'door'
							? room.doors.find(door => door.up === null && door.key !== null)
							: (target === 'gold' && item?.kind === 'IGold') ||
								  (target === 'key' && item?.kind === 'IKey') ||
								  (target === 'heal' && item?.kind === 'IHeal') ||
								  (target === 'object' && scenario?.kind.type === 'object') ||
								  (target === 'scenario' &&
										scenario?.kind.type === 'monsters' &&
										scenario.kind.keys.every(k => k !== 'any' && Object.hasOwn(monsterByKey, k)))
								? item
								: null;
				if (!point) continue;
				const to = { x: point.x, y: point.y, l };
				for (const [dx, dy] of directions) {
					const from = { x: to.x - dx, y: to.y - dy, l };
					if (!level.table[from.x]?.[from.y]) continue;
					const session = createMtDungeonSession(cfg);
					session.position = from;
					const command = { ...from, dx, dy, dl: 0 };
					if (target === 'door' && 'key' in point && typeof point.key === 'number') {
						const key = point.key;
						session.keys = Array.from({ length: Math.max(session.keys.length, key + 1) }, (_, index) => index === key);
						const result = applyMtDungeonCommandBatch(cfg, session, [command]);
						if (!result.ok || result.session.position.x !== to.x || result.session.position.y !== to.y) continue;
					}
					if (target === 'heal') {
						session.position = to;
					} else if (target === 'guardian' || target === 'scenario' || target === 'object') {
						session.pending = {
							kind: target === 'guardian' ? 'guardian' : 'scenario',
							from,
							to,
							flag: getMtFlagIndex(cfg.map, l, to.x, to.y),
							itemValue: target === 'guardian' ? null : item!.value
						};
						session.locked = true;
					}
					if (target === 'key' || target === 'gold') {
						const result = applyMtDungeonCommandBatch(cfg, session, [command]);
						if (
							!result.ok ||
							(target === 'key' && !result.session.keys.includes(true)) ||
							(target === 'gold' && result.session.pending?.kind !== 'gold')
						)
							continue;
					}
					return { cfg, session, command };
				}
			}
		}
	}
	throw new Error(`No original fixture for ${dungeonId}/${target}`);
}

async function party(dungeonId: string) {
	const definition = archive.definition(dungeonId);
	const placeId = Object.values(placeListv2).find(place => place.name === definition.enter.place)?.placeId;
	if (placeId === undefined) throw new Error('Unknown fixture entrance');
	const user = await createTestUser({ withTutorial: false });
	const leader = await createTestDinoz({ userId: user.id, placeId, level: 20, canRename: false, life: 45 });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	const cookie = createAuthCookie(server, user);
	const base = `/api/dungeon/mt/${leader.id}`;
	return { user, leader, identity, cookie, base };
}
type Party = Awaited<ReturnType<typeof party>>;

async function fixture(dungeonId: string, target: Target = 'start') {
	const f = await party(dungeonId);
	const setup = dungeonFixture(dungeonId, target);
	expect(await prismaMtDungeonRunRepository.createIfAbsent(f.identity, setup.session)).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: f.identity });
	return { ...f, ...setup, run };
}

function post(f: Party, route: string, payload: object) {
	return server.inject({ method: 'POST', url: f.base + route, payload, headers: { cookie: f.cookie } });
}
function get(f: Party, route = '') {
	return server.inject({ method: 'GET', url: f.base + route, headers: { cookie: f.cookie } });
}
function denied(
	response: { statusCode: number; body: string; json(): { code: string } },
	status = 409,
	code = 'monisl-disabled'
) {
	expect(response.statusCode, response.body).toBe(status);
	expect(response.json().code).toBe(code);
}

async function snapshot(f: Party) {
	const userId = f.user.id;
	return {
		runs: await prisma.mtDungeonRun.findMany({ where: { userId }, include: { mtFightAttempts: true } }),
		dinoz: await prisma.dinoz.findMany({
			where: { userId },
			include: { catches: true, items: true, status: true, missions: true }
		}),
		wallets: await prisma.userWallet.findMany({ where: { userId } }),
		goldPools: await prisma.mtDungeonGoldPool.findMany(),
		items: await prisma.userItems.findMany({ where: { userId } }),
		rewards: await prisma.userRewards.findMany({ where: { userId } }),
		progress: await prisma.mtDungeonProgress.findMany({ where: { userId } }),
		receipts: await prisma.mtDungeonFightReceipt.findMany({ where: { userId } }),
		logs: await prisma.gameLog.count({ where: { userId } })
	};
}

type RunFixture = Awaited<ReturnType<typeof fixture>>;
function leave(f: RunFixture, revision = f.run.revision) {
	return post(f, '/suspended-exit', { runId: f.run.id, revision });
}

async function prepareForExit(f: RunFixture, route = '/guardian/fight') {
	flags.enabled = true;
	const prepared = await post(f, route + '/prepare', { revision: f.run.revision });
	flags.enabled = false;
	expect(prepared.statusCode, prepared.body).toBe(200);
	const { token } = prepared.json<{ token: string }>();
	return prisma.mtDungeonFightAttempt.findUniqueOrThrow({ where: { token } });
}

describe('suspended exit', () => {
	it.each(island)('returns %s to the entrance with discoveries and unchanged assets', async id => {
		const f = await fixture(id);
		const follower = await createTestDinoz({
			userId: f.user.id,
			placeId: f.leader.placeId as PlaceEnum,
			life: 21,
			experience: 12,
			fight: false
		});
		await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: f.leader.id } });
		await prisma.dinozCatch.create({ data: { dinozId: follower.id, hp: 15, monsterId: Monster.GOUPIGNON } });
		await prisma.userItems.create({
			data: { userId: f.user.id, itemId: itemList[Item.HOT_BREAD].itemId, quantity: 2 }
		});
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: { keys: [true], flags: [1] } });
		const before = await snapshot(f);
		expect((await get(f)).json()).toMatchObject({ runId: f.run.id, suspended: true });
		const response = await leave(f);
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toEqual({ runId: f.run.id, placeId: f.leader.placeId, cancelledPrepared: false });
		const after = await snapshot(f);
		expect(after).toEqual({
			...before,
			runs: [],
			progress: [
				expect.objectContaining({
					dungeonId: id,
					stageStates: {
						[f.run.mapId]: { keys: [true], flags: [1], fog: Array.from(f.run.fog!) }
					}
				})
			]
		});
		expect(await prisma.userScenario.count({ where: { userId: f.user.id } })).toBe(0);
		const fresh = createMtDungeonSession(f.cfg);
		expect(await prismaMtDungeonRunRepository.createIfAbsent(f.identity, fresh)).toBe(true);
		const replay = await post(f, '/suspended-exit', { runId: f.run.id.toUpperCase(), revision: f.run.revision });
		expect(replay.json()).toEqual(response.json());
		expect(await prisma.mtDungeonRun.count({ where: f.identity })).toBe(1);
		denied(await leave(f, f.run.revision + 1), 409, 'conflict');
	});

	it.each(other)('does not change non-MONISL expedition %s', async id => {
		const f = await fixture(id);
		const before = await snapshot(f);
		denied(await leave(f), 409, 'not-suspended');
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonSuspendedExit.count()).toBe(0);
	});

	it('requires the owner, the expected revision, a root leader, and an intact party at the entrance', async () => {
		const f = await fixture('mbegin');
		const stranger = await createTestUser({ withTutorial: false });
		const strangerResponse = await server.inject({
			method: 'POST',
			url: f.base + '/suspended-exit',
			payload: { runId: f.run.id, revision: f.run.revision },
			headers: { cookie: createAuthCookie(server, stranger) }
		});
		denied(strangerResponse, 404, 'not-found');
		denied(await leave(f, f.run.revision + 1), 409, 'conflict');
		flags.enabled = true;
		denied(await leave(f), 409, 'not-suspended');
		flags.enabled = false;
		const badFollower = await createTestDinoz({ userId: stranger.id });
		await prisma.dinoz.update({
			where: { id: badFollower.id },
			data: { leaderId: f.leader.id, placeId: f.leader.placeId }
		});
		denied(await leave(f), 409, 'invalid-party');
		await prisma.dinoz.update({ where: { id: badFollower.id }, data: { leaderId: null } });
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { leaderId: badFollower.id } });
		denied(await leave(f), 409, 'invalid-party');
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { leaderId: null, placeId: badFollower.placeId } });
		const before = await snapshot(f);
		denied(await leave(f), 409, 'invalid-party');
		expect(await snapshot(f)).toEqual(before);
	});

	it('preserves a previously saved checkpoint rather than overwriting divergent discoveries', async () => {
		const f = await fixture('mquetz');
		await prisma.mtDungeonProgress.create({
			data: {
				...f.identity,
				dungeonId: 'mquetz',
				stageStates: {
					[f.run.mapId]: { keys: [true], flags: [1], fog: Array.from(f.run.fog!) }
				}
			}
		});
		const before = await snapshot(f);
		denied(await leave(f), 409, 'invalid-checkpoint');
		expect(await snapshot(f)).toEqual(before);
	});

	it.each([
		['mbegin', 'guardian', '/guardian/fight'],
		['mquetz', 'scenario', '/fight']
	] as const)(
		'cancels a proven no-effect preparation in %s and records durable evidence',
		async (id, target, route) => {
			const f = await fixture(id, target);
			const attempt = await prepareForExit(f, route);
			expect(attempt.atomicPreparationVersion).toBe(2);
			expect(attempt.fightSeed).not.toBe(attempt.token);
			const before = await snapshot(f);
			const response = await leave(f);
			expect(response.statusCode, response.body).toBe(200);
			expect(response.json().cancelledPrepared).toBe(true);
			const archived = await prisma.mtDungeonSuspendedExit.findUniqueOrThrow({ where: { runId: f.run.id } });
			expect(archived.cancelledAttempt).toMatchObject({
				attemptId: attempt.id,
				token: attempt.token,
				fightSeed: attempt.fightSeed,
				atomicPreparationVersion: 2,
				reason: 'suspended-exit'
			});
			denied(await post(f, route + '/resolve', { token: attempt.token }), 404, 'not-found');
			expect(await snapshot(f)).toEqual({ ...before, runs: [], progress: [expect.anything()] });
			expect(await prisma.mtDungeonFightAttempt.count()).toBe(0);
		}
	);

	it('blocks settlement with a historically public seed but permits verified evacuation', async () => {
		const f = await fixture('mquetz', 'scenario');
		const attempt = await prepareForExit(f, '/fight');
		await prisma.mtDungeonFightAttempt.update({
			where: { id: attempt.id },
			data: { atomicPreparationVersion: 1, fightSeed: attempt.token }
		});
		flags.enabled = true;
		const before = await snapshot(f);
		denied(await post(f, '/fight/prepare', { revision: f.run.revision }), 409, 'review-required');
		denied(await post(f, '/fight/resolve', { token: attempt.token }), 409, 'review-required');
		expect(await snapshot(f)).toEqual(before);
		flags.enabled = false;
		const response = await leave(f);
		expect(response.statusCode, response.body).toBe(200);
		const archive = await prisma.mtDungeonSuspendedExit.findUniqueOrThrow({ where: { runId: f.run.id } });
		expect(archive.cancelledAttempt).toMatchObject({ attemptId: attempt.id, atomicPreparationVersion: 1 });
	});

	it.each([
		'legacy',
		'PROCESSING',
		'REVIEW',
		'result',
		'binding',
		'receipt',
		'legacy-completed',
		'invalid-receipt'
	] as const)('keeps %s evidence intact when safety cannot be demonstrated', async kind => {
		const f = await fixture('mbegin', 'guardian');
		const attempt = await prepareForExit(f);
		if (kind === 'legacy')
			await prisma.mtDungeonFightAttempt.update({
				where: { id: attempt.id },
				data: { atomicPreparationVersion: null }
			});
		if (kind === 'PROCESSING' || kind === 'REVIEW')
			await prisma.mtDungeonFightAttempt.update({
				where: { id: attempt.id },
				data: { status: kind }
			});
		if (kind === 'result')
			await prisma.mtDungeonFightAttempt.update({
				where: { id: attempt.id },
				data: { result: Prisma.JsonNull }
			});
		if (kind === 'binding')
			await prisma.mtDungeonFightAttempt.update({
				where: { id: attempt.id },
				data: { pendingJson: '{}' }
			});
		if (kind === 'invalid-receipt')
			await prisma.mtDungeonFightAttempt.update({ where: { id: attempt.id }, data: { status: 'COMPLETED' } });
		if (kind === 'receipt' || kind === 'invalid-receipt')
			await prisma.mtDungeonFightReceipt.create({
				data: {
					...f.identity,
					attemptId: attempt.id,
					token: attempt.token,
					runId: f.run.id,
					scenarioIndex: attempt.scenarioIndex,
					result: kind === 'invalid-receipt' ? Prisma.JsonNull : { result: true }
				}
			});
		if (kind === 'legacy-completed')
			await prisma.mtDungeonFightAttempt.update({
				where: { id: attempt.id },
				data: { status: 'COMPLETED', result: { result: true } }
			});
		const before = await snapshot(f);
		denied(await leave(f), 409, kind === 'PROCESSING' || kind === 'REVIEW' ? 'review-required' : 'unverified-attempt');
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonSuspendedExit.count()).toBe(0);
	});

	it('preserves the confirmed combat receipt across the exit and replays it without new rewards', async () => {
		const f = await fixture('mbegin', 'guardian');
		const attempt = await prepareForExit(f);
		await prisma.mtDungeonFightAttempt.update({ where: { id: attempt.id }, data: { status: 'COMPLETED' } });
		const stored = { result: true, goldEarned: 0, xpEarned: 33 };
		await prisma.mtDungeonFightReceipt.create({
			data: {
				...f.identity,
				attemptId: attempt.id,
				token: attempt.token,
				runId: f.run.id,
				scenarioIndex: attempt.scenarioIndex,
				result: stored
			}
		});
		const initial = await snapshot(f);
		const exit = await leave(f);
		expect(exit.statusCode, exit.body).toBe(200);
		const replay = await post(f, '/guardian/fight/resolve', { token: attempt.token });
		expect(replay.statusCode, replay.body).toBe(200);
		expect(replay.json()).toEqual(stored);
		expect(await snapshot(f)).toEqual({ ...initial, runs: [], progress: [expect.anything()] });
	});

	it('rolls back discoveries, cancellation receipt and live rows after an injected failure', async () => {
		const f = await fixture('mbegin', 'guardian');
		await prepareForExit(f);
		const before = await snapshot(f);
		flags.failExit = true;
		try {
			expect((await leave(f)).statusCode).toBe(500);
			expect(flags.reachedDelete).toBe(true);
		} finally {
			flags.failExit = false;
		}
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonSuspendedExit.count()).toBe(0);
		expect((await leave(f)).statusCode).toBe(200);
	});

	it('diagnoses the committed run while an exit and combat settlement are queued', async () => {
		const f = await fixture('mbegin', 'guardian');
		const attempt = await prepareForExit(f);
		const admin = await createTestUser({ role: 'ADMIN' });
		const diagnose = () =>
			server.inject({
				method: 'GET',
				url: '/api/admin/mt-dungeon/integrity',
				headers: { cookie: createAuthCookie(server, admin) }
			});
		const resolve = () => post(f, '/guardian/fight/resolve', { token: attempt.token });
		const before = await snapshot(f);
		const key = { kind: 'gameplay', userId: f.user.id } as const;
		const [exited, settled] = await withAdvisoryBarrier([key], async holder => {
			const first = await startQueued(holder, key, 1, () => leave(f));
			const second = await startQueued(holder, key, 2, resolve);
			try {
				const diagnosis = await diagnose();
				expect(diagnosis.statusCode, diagnosis.body).toBe(200);
				expect(diagnosis.json().entries).toMatchObject([{ runId: f.run.id, findings: [] }]);
			} finally {
				await holder.release();
			}
			return Promise.all([first.result, second.result]);
		});
		expect(exited.statusCode, exited.body).toBe(200);
		// A serializable reader may still see the suspended attempt from before the exit committed.
		if (settled.statusCode === 409) denied(settled);
		else denied(settled, 404, 'not-found');
		denied(await resolve(), 404, 'not-found');
		const after = await snapshot(f);
		expect(after).toEqual({ ...before, runs: [], progress: after.progress });
		expect(after.progress).toHaveLength(1);
		expect(await prisma.mtDungeonSuspendedExit.count()).toBe(1);
		const diagnosis = await diagnose();
		expect(diagnosis.statusCode, diagnosis.body).toBe(200);
		expect(diagnosis.json().entries).toEqual([]);
	});

	it('preserves an offsite living expedition for administrative diagnosis', async () => {
		const f = await fixture('mbegin');
		const admin = await createTestUser({ role: 'ADMIN' });
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: PlaceEnum.DINOVILLE } });
		const before = await snapshot(f);
		denied(await leave(f), 409, 'invalid-party');
		denied(await post(f, '/world/exit', { revision: f.run.revision }));
		denied(await post(f, '/defeat/evacuate', { revision: f.run.revision }), 409, 'party-not-wiped');
		const diagnosis = await server.inject({
			method: 'GET',
			url: '/api/admin/mt-dungeon/integrity',
			headers: { cookie: createAuthCookie(server, admin) }
		});
		expect(diagnosis.statusCode, diagnosis.body).toBe(200);
		expect(diagnosis.json().entries).toMatchObject([
			{
				runId: f.run.id,
				findings: expect.arrayContaining([expect.objectContaining({ code: 'location-mismatch', dinozId: f.leader.id })])
			}
		]);
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonSuspendedExit.count()).toBe(0);
	});

	it('serializes two exits and returns the same receipt once', async () => {
		const f = await fixture('mbegin', 'guardian');
		await prepareForExit(f);
		const key = { kind: 'gameplay', userId: f.user.id } as const;
		const [first, repeat] = await withAdvisoryBarrier([key], async holder => {
			const a = await startQueued(holder, key, 1, () => leave(f));
			const b = await startQueued(holder, key, 2, () => leave(f));
			await holder.release();
			return Promise.all([a.result, b.result]);
		});
		expect(first.statusCode, first.body).toBe(200);
		expect(repeat.statusCode, repeat.body).toBe(200);
		expect(repeat.json()).toEqual(first.json());
		expect(await prisma.mtDungeonSuspendedExit.count()).toBe(1);
		expect(await prisma.mtDungeonProgress.count()).toBe(1);
		expect(await prisma.mtDungeonRun.count()).toBe(0);
		const missing = await post(f, '/suspended-exit', { runId: randomUUID(), revision: 0 });
		denied(missing, 404, 'not-found');
	});
});

describe('MONISL suspension', () => {
	it.each(island)('rejects entry to %s and reads a suspended existing session without writing', async id => {
		const p = await party(id);
		const entry = await server.inject({
			method: 'POST',
			url: '/api/dungeon/mt/start',
			payload: { leaderDinozId: p.leader.id },
			headers: { cookie: p.cookie }
		});
		denied(entry, 403);
		expect(await prisma.mtDungeonRun.count()).toBe(0);
		const f = await fixture(id);
		const before = await snapshot(f);
		for (const route of ['', '/view', '/blocks', '/journal', '/encounter']) {
			const response = await get(f, route);
			expect(response.statusCode, response.body).toBe(200);
			expect(response.json().suspended).toBe(true);
		}
		denied(
			await post(f, '/commands', {
				revision: f.run.revision,
				commands: [{ ...f.session.position, dx: 1, dy: 0, dl: 0 }]
			})
		);
		denied(await post(f, '/transition', { revision: f.run.revision, action: 'forward' }));
		denied(await post(f, '/world/exit', { revision: f.run.revision }));
		denied(await post(f, '/actions/irma', { revision: f.run.revision }));
		expect(await snapshot(f)).toEqual(before);
	});

	it.each(other)('keeps %s available for exploration without MONISL', async id => {
		const f = await fixture(id);
		expect((await get(f)).json().suspended).toBe(false);
		const candidates = directions.map(([dx, dy]) => ({ ...f.session.position, dx, dy, dl: 0 }));
		const command = candidates.find(candidate => {
			const result = applyMtDungeonCommandBatch(f.cfg, f.session, [candidate]);
			return result.ok && !result.session.pending && result.session.revision > f.session.revision;
		});
		if (!command) throw new Error('No valid exploration command from the original entrance');
		const response = await post(f, '/commands', { revision: f.run.revision, commands: [command] });
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json().session.revision).toBeGreaterThan(f.run.revision);
	});

	it.each([
		['mbegin', 'key'],
		['mbegin', 'gold'],
		['mcuzco', 'door'],
		['mquetz', 'object'],
		['mcuzco', 'heal']
	] as const)('does not change resources for %s/%s', async (id, target) => {
		const f = await fixture(id, target);
		const itemId = itemList[Item.HOT_BREAD].itemId;
		await prisma.userItems.create({ data: { itemId, userId: f.user.id, quantity: 2 } });
		const before = await snapshot(f);
		if (target === 'heal') {
			const response = await server.inject({
				method: 'GET',
				url: `/api/inventory/${f.leader.id}/${itemId}`,
				headers: { cookie: f.cookie }
			});
			denied(response);
		} else if (target === 'object') {
			const preview = await get(f, '/encounter');
			expect(preview.statusCode, preview.body).toBe(200);
			expect(preview.json().suspended).toBe(true);
			denied(await post(f, '/scenario/resolve', { revision: f.run.revision }));
		} else {
			expect(f.command).not.toBeNull();
			denied(await post(f, '/commands', { revision: f.run.revision, commands: [f.command] }));
		}
		expect(await snapshot(f)).toEqual(before);
		if (target === 'key') {
			flags.enabled = true;
			const command = { revision: f.run.revision, commands: [f.command] };
			const resumed = await post(f, '/commands', command);
			expect(resumed.statusCode, resumed.body).toBe(200);
			expect(resumed.json().session.keyIds.length).toBeGreaterThan(0);
			expect(resumed.json().session.revision).toBe(f.run.revision + 1);
			expect((await prisma.mtDungeonRun.findFirstOrThrow({ where: f.identity })).id).toBe(f.run.id);
			const paid = await snapshot(f);
			denied(await post(f, '/commands', command), 409, 'conflict');
			expect(await snapshot(f)).toEqual(paid);
		}
	});

	it('cannot complete Cuzcús at the valid final boundary while suspended', async () => {
		const f = await fixture('mcuzco');
		const cfg = archive.configuration('mcuzco_2');
		const session = createMtDungeonSession(cfg);
		const point = cfg.map.exit;
		session.position = point;
		session.locked = true;
		session.pending = { kind: 'boundary-exit', from: point, to: point, flag: null, itemValue: null };
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(session) });
		const before = await snapshot(f);
		denied(await post(f, '/world/exit', { revision: session.revision }));
		expect(await snapshot(f)).toEqual(before);
	});

	it.each([
		['scenario', 'mquetz', '/fight'],
		['guardian', 'mbegin', '/guardian/fight']
	] as const)('preserves the %s attempt and reproduces its receipt after resuming', async (target, id, route) => {
		const f = await fixture(id, target);
		if (target === 'guardian') {
			const evidence = await get(f, '/encounter/original-evidence');
			expect(evidence.statusCode, evidence.body).toBe(200);
			expect(evidence.json()).toMatchObject({ suspended: true, kind: 'guardian' });
		}
		denied(await post(f, route + '/prepare', { revision: f.run.revision }));
		expect(await prisma.mtDungeonFightAttempt.count()).toBe(0);
		flags.enabled = true;
		const prepared = await post(f, route + '/prepare', { revision: f.run.revision });
		expect(prepared.statusCode, prepared.body).toBe(200);
		const { token } = prepared.json<{ token: string }>();
		flags.enabled = false;
		const preparedState = await snapshot(f);
		denied(await post(f, route + '/resolve', { token }));
		expect(await snapshot(f)).toEqual(preparedState);
		for (const [status, code] of [
			['PROCESSING', 'already-processing'],
			['REVIEW', 'review-required']
		] as const) {
			await prisma.mtDungeonFightAttempt.update({ where: { token }, data: { status } });
			const uncertain = await snapshot(f);
			denied(await post(f, route + '/resolve', { token }), 409, code);
			expect(await snapshot(f)).toEqual(uncertain);
		}
		// Fixture reverts only its injected legacy status, preserving its original token and seed.
		await prisma.mtDungeonFightAttempt.update({ where: { token }, data: { status: 'PREPARED' } });
		flags.enabled = true;
		const same = await post(f, route + '/prepare', { revision: f.run.revision });
		expect(same.statusCode, same.body).toBe(200);
		expect(same.json().token).toBe(token);
		const result = await post(f, route + '/resolve', { token });
		expect(result.statusCode, result.body).toBe(200);
		const paid = await snapshot(f);
		expect(paid.receipts).toHaveLength(1);
		expect(paid.dinoz[0]?.fight).toBe(false);
		flags.enabled = false;
		const replay = await post(f, route + '/resolve', { token });
		expect(replay.statusCode, replay.body).toBe(200);
		expect(replay.json()).toEqual(result.json());
		expect(await snapshot(f)).toEqual(paid);
	});

	it('checks suspension after acquiring the gameplay lock', async () => {
		const f = await fixture('mbegin', 'guardian');
		const before = await snapshot(f);
		const key = { kind: 'gameplay', userId: f.user.id } as const;
		flags.enabled = true;
		const result = await withAdvisoryBarrier([key], async holder => {
			const queued = await startQueued(holder, key, 1, () =>
				post(f, '/guardian/fight/prepare', { revision: f.run.revision })
			);
			flags.enabled = false;
			await holder.release();
			return queued.result;
		});
		denied(result);
		expect(await snapshot(f)).toEqual(before);
	});
});
