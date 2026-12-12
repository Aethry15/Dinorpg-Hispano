import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { getLevelXp } from '@dinorpg/core/utils/dinozUtils.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameLogType, type Prisma } from '../../../../prisma/index.js';
import { createCatch, removeCatch, updateCatch } from '../../../src/Dinoz/Controller/dinozCatches.controller.js';
import { prismaMtDungeonRunRepository } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { prepareMtDungeonFight, resolveMtDungeonFight } from '../../../src/Dungeon/Service/mtDungeonFight.service.js';
import {
	prepareMtGuardianTrial,
	resolveMtGuardianTrial
} from '../../../src/Dungeon/Service/mtDungeonGuardianTrial.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import * as fightService from '../../../src/Fight/Service/fight.service.js';
import { expireMarketOffer } from '../../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

type Failure = 'reward' | 'action' | 'separation' | 'progress' | 'receipt' | 'deletion';
vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: { ...config, world: { ...config.world, activeFeatures: [...config.world.activeFeatures, 'monisl'] } }
	};
});

const fail = vi.hoisted(() => ({ phase: null as Failure | null, reached: false }));
const timings: { path: string; ms: number }[] = [];

vi.mock(import('../../../src/utils/database/userGameplayLock.js'), async original => {
	const locks = await original();
	return {
		...locks,
		withUserGameplayTransaction: <T>(
			userId: string,
			operation: (tx: Prisma.TransactionClient) => Promise<T>,
			options?: Parameters<typeof locks.withUserGameplayTransaction>[2]
		) => locks.withUserGameplayTransaction(userId, tx => operation(injectFailure(tx)), options)
	};
});

function phaseFor(delegate: string, method: string, args: { data?: { fight?: boolean; leaderId?: number | null } }[]) {
	if (delegate === 'dinoz' && method === 'update' && args[0]?.data && Object.hasOwn(args[0].data, 'life'))
		return 'reward';
	if (delegate === 'dinoz' && method === 'updateMany' && args[0]?.data?.fight === false) return 'action';
	if (delegate === 'dinoz' && method === 'updateMany' && args[0]?.data?.leaderId === null) return 'separation';
	if (delegate === 'mtDungeonRun' && method === 'updateMany') return 'progress';
	if (delegate === 'mtDungeonFightReceipt' && method === 'create') return 'receipt';
	if (delegate === 'mtDungeonRun' && method === 'deleteMany') return 'deletion';
}

function injectFailure(tx: Prisma.TransactionClient): Prisma.TransactionClient {
	if (!fail.phase) return tx;
	return new Proxy(tx, {
		get(target, delegate) {
			const model = Reflect.get(target, delegate, target);
			if (!['dinoz', 'mtDungeonRun', 'mtDungeonFightReceipt'].includes(String(delegate))) return model;
			return new Proxy(model, {
				get(model, method) {
					const operation = Reflect.get(model, method, model);
					if (typeof operation !== 'function') return operation;
					return async (...args: Parameters<typeof phaseFor>[2]) => {
						const result = await Reflect.apply(operation, model, args);
						const phase = phaseFor(String(delegate), String(method), args);
						// Ignore the initial cleanup of pre-existing dead followers when it changed no rows.
						const changedRows = result as { count?: number } | undefined;
						if (phase === fail.phase && (phase !== 'separation' || (changedRows?.count ?? 0) > 0)) {
							fail.reached = true;
							throw new Error('Injected after ' + phase);
						}
						return result;
					};
				}
			});
		}
	});
}

beforeEach(async () => {
	fail.phase = null;
	fail.reached = false;
	await cleanDatabase();
});

afterAll(() => console.info('J7.1-B settlement timings', JSON.stringify(timings)));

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

async function fixture(kind: Kind, initialExperience: readonly [number, number] = [0, 0]) {
	const { cfg, from, to, itemValue } = kind === 'guardian' ? guardianPosition() : scenarioPosition();
	const definition = getMtDungeonArchive().definition(cfg.mapId.slice(0, cfg.mapId.lastIndexOf('_')));
	const placeId = Object.values(placeListv2).find(place => place.name === definition.enter.place)?.placeId;
	if (placeId === undefined) throw new Error('Unsupported dungeon entrance');
	const user = await createTestUser({ withTutorial: false });
	const options = { userId: user.id, placeId, level: 4, canRename: false };
	const leader = await createTestDinoz({ ...options, experience: initialExperience[0] });
	const follower = await createTestDinoz({ ...options, experience: initialExperience[1] });
	await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: leader.id } });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	const session = createMtDungeonSession(cfg);
	session.position = from;
	session.pending = { kind, from, to, flag: getMtFlagIndex(cfg.map, to.l, to.x, to.y), itemValue };
	session.locked = true;
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, session)).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	const { token } = await handlers[kind].prepare(identity, session.revision);
	return { user, leader, follower, identity, session, run, token, settle: handlers[kind].settle };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const calculate = fightService.calculateFightVsMonsters;

function controlOutcome(outcome: FightOutcome, casualties: number[] = [], withLoot = false) {
	vi.spyOn(fightService, 'calculateFightVsMonsters').mockImplementation((...args) => {
		const result = calculate(...args);
		const life = new Map(args[0].map(dinoz => [dinoz.id, dinoz.life]));
		return {
			...result,
			outcome,
			catches: withLoot ? [{ dinozId: args[0][0]!.id, monsterId: Monster.MINIMOUK, hp: 20 }] : result.catches,
			attackers: result.attackers.map(attacker => ({
				...attacker,
				...(withLoot && attacker.dinozId === args[0][0]!.id
					? { statusGained: [DinozStatusId.WATER_CHARM], itemsUsed: [Item.GOBLIN_MERGUEZ] }
					: {}),
				hpLost: casualties.includes(attacker.dinozId) ? life.get(attacker.dinozId)! : 1
			}))
		};
	});
}

async function snapshot(f: Fixture) {
	return {
		dinoz: await prisma.dinoz.findMany({
			where: { userId: f.user.id },
			orderBy: { id: 'asc' },
			include: {
				status: { orderBy: { statusId: 'asc' } },
				items: { orderBy: { itemId: 'asc' } },
				catches: { orderBy: { id: 'asc' } }
			}
		}),
		run: await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } }),
		attempt: await prisma.mtDungeonFightAttempt.findUnique({ where: { token: f.token } }),
		receipt: await prisma.mtDungeonFightReceipt.findUnique({ where: { token: f.token } }),
		progress: await prisma.mtDungeonProgress.findFirst({ where: f.identity }),
		logs: await prisma.gameLog.count({ where: { userId: f.user.id } }),
		statistics: await prisma.userTracking.findMany({ where: { userId: f.user.id }, orderBy: { stat: 'asc' } }),
		items: await prisma.userItems.findMany({ where: { userId: f.user.id }, orderBy: { itemId: 'asc' } }),
		wallets: await prisma.userWallet.findMany({ where: { userId: f.user.id }, orderBy: { type: 'asc' } })
	};
}

async function timed(path: string, operation: () => Promise<unknown>) {
	const start = performance.now();
	try {
		await operation();
	} finally {
		timings.push({ path, ms: Math.round(performance.now() - start) });
	}
}

describe.each(['scenario', 'guardian'] as const)('%s atomic fight settlement', kind => {
	it.each([
		[FightOutcome.AttackerWin, 'victory'],
		[FightOutcome.DefenderWin, 'defeat'],
		[FightOutcome.Tie, 'tie'],
		[FightOutcome.Timeout, 'timeout']
	] as const)('projects and replays %s as %s without reclassifying a legacy receipt', async (motorOutcome, outcome) => {
		const f = await fixture(kind);
		controlOutcome(motorOutcome);
		const app = await buildServer({ startBackgroundJobs: false });
		try {
			const route = kind === 'guardian' ? 'guardian/fight' : 'fight';
			const request = () =>
				app.inject({
					method: 'POST',
					url: '/api/dungeon/mt/' + f.leader.id + '/' + route + '/resolve',
					payload: { token: f.token },
					headers: { cookie: createAuthCookie(app, f.user) }
				});
			const [a, b] = await Promise.all([request(), request()]);
			expect(a.statusCode, a.body).toBe(200);
			expect(b.statusCode, b.body).toBe(200);
			expect(a.json()).toMatchObject({ result: outcome === 'victory', outcome });
			expect(b.json()).toEqual(a.json());
			const saved = await snapshot(f);
			expect(saved.receipt?.result).toEqual(a.json());
			expect(saved.dinoz.every(dinoz => !dinoz.fight)).toBe(true);
			if (outcome !== 'victory') {
				expect(a.json()).toMatchObject({ xpEarned: 0, goldEarned: 0, levelUp: false });
				expect(saved.dinoz.map(dinoz => dinoz.experience)).toEqual([0, 0]);
				expect(await prismaMtDungeonRunRepository.load(f.identity)).toMatchObject({
					flags: f.session.flags,
					position: f.session.position,
					locked: false
				});
			}

			const { outcome: _explicit, ...legacy } = a.json<Prisma.InputJsonObject>();
			await prisma.mtDungeonFightReceipt.update({ where: { token: f.token }, data: { result: legacy } });
			expect((await request()).json()).toEqual(legacy);
			expect(await snapshot(f)).toEqual({
				...saved,
				receipt: { ...saved.receipt, result: legacy }
			});
		} finally {
			await app.close();
		}
	});

	it('returns review for a malformed durable result and retains the exact row and patrimony', async () => {
		const f = await fixture(kind);
		await f.settle(f.identity, f.token);
		const malformed = { result: true, dungeonReturn: { leaderDinozId: f.leader.id, mapId: f.run.mapId } };
		await prisma.mtDungeonFightReceipt.update({ where: { token: f.token }, data: { result: malformed } });
		const before = await snapshot(f);
		const encoded = () => prisma.$queryRaw<{ bytes: string }[]>`
			SELECT encode(jsonb_send("result"), 'hex') AS bytes
			FROM "MtDungeonFightReceipt" WHERE "token" = ${f.token}::uuid`;
		const bytes = await encoded();
		const thirdParty = await createTestUser({ withTutorial: false });
		const app = await buildServer({ startBackgroundJobs: false });
		try {
			const route = kind === 'guardian' ? 'guardian/fight' : 'fight';
			const request = (user: typeof f.user) =>
				app.inject({
					method: 'POST',
					url: '/api/dungeon/mt/' + f.leader.id + '/' + route + '/resolve',
					payload: { token: f.token },
					headers: { cookie: createAuthCookie(app, user) }
				});
			for (const response of await Promise.all([request(f.user), request(f.user)])) {
				expect(response.statusCode).toBe(409);
				expect(response.json()).toEqual({ code: 'review-required' });
				expect(response.headers['cache-control']).toContain('no-store');
			}
			const denied = await request(thirdParty);
			expect(denied.statusCode).toBe(404);
			expect(denied.json()).toEqual({ code: 'not-found' });
			expect(await snapshot(f)).toEqual(before);
			expect(await encoded()).toEqual(bytes);
		} finally {
			await app.close();
		}
	});

	it('records individual XP metadata and the group result only once', async () => {
		const f = await fixture(kind, [getLevelXp(4) - 1, 2]);
		controlOutcome(FightOutcome.AttackerWin);
		const readLogs = () =>
			prisma.gameLog.findMany({
				where: { userId: f.user.id, type: GameLogType.XPEarned },
				select: { dinozId: true, values: true, metadata: true },
				orderBy: { dinozId: 'asc' }
			});
		const result = await f.settle(f.identity, f.token);
		const saved = await snapshot(f);
		const logs = await readLogs();
		const total = saved.dinoz.reduce((sum, dinoz) => sum + dinoz.experience, 0);
		expect(result).toMatchObject({ xpEarned: total - f.leader.experience - f.follower.experience, levelUp: true });
		expect(logs).toEqual(
			[f.leader, f.follower].map((before, index) => {
				const experience = saved.dinoz[index]!.experience;
				expect(experience).toBeGreaterThan(before.experience);
				return {
					dinozId: before.id,
					values: [String(experience - before.experience)],
					metadata: {
						source: 'fight',
						level: before.level,
						previousExperience: before.experience,
						newExperience: experience,
						levelup: index === 0
					}
				};
			})
		);
		expect(await f.settle(f.identity, f.token)).toEqual(result);
		expect(await readLogs()).toEqual(logs);
		expect(await snapshot(f)).toEqual(saved);
	});

	it('commits the real calculator outcome once under simultaneous requests', async () => {
		const f = await fixture(kind);
		let first: Awaited<ReturnType<typeof f.settle>> | undefined;
		await timed(kind + ' simultaneous native engine', async () => {
			const results = await Promise.all([f.settle(f.identity, f.token), f.settle(f.identity, f.token)]);
			expect(results[0]).toEqual(results[1]);
			first = results[0];
		});
		const saved = await snapshot(f);
		expect(saved.receipt).toMatchObject({ ...f.identity, runId: f.run.id, result: first });
		expect(saved.dinoz.map(dinoz => dinoz.fight)).toEqual([false, false]);
		expect(await f.settle(f.identity, f.token)).toEqual(first);
		expect(await snapshot(f)).toEqual(saved);
	});

	it('advances on victory and detaches the dead follower while preserving the run', async () => {
		const f = await fixture(kind);
		await prisma.dinozItems.create({ data: { dinozId: f.leader.id, itemId: Item.GOBLIN_MERGUEZ } });
		controlOutcome(FightOutcome.AttackerWin, [f.follower.id], true);
		const [a, b] = await Promise.all([f.settle(f.identity, f.token), f.settle(f.identity, f.token)]);
		expect(a).toEqual(b);
		expect(a).toMatchObject({ result: true, goldEarned: 0 });
		const saved = await snapshot(f);
		expect(saved.run).toMatchObject({ revision: f.session.revision + 1, locked: false });
		expect(saved.attempt?.status).toBe('COMPLETED');
		expect(saved.dinoz[0]!.experience).toBeGreaterThan(0);
		expect(saved.dinoz[1]).toMatchObject({ life: 0, leaderId: null, fight: false });
		expect(saved.dinoz[0]).toMatchObject({
			items: [],
			catches: [{ monsterId: Monster.MINIMOUK, hp: 20 }],
			status: [{ statusId: DinozStatusId.WATER_CHARM }]
		});
		expect(saved.statistics).toContainEqual(expect.objectContaining({ stat: StatTracking.MERGUEZ, quantity: 1 }));
		expect(await f.settle(f.identity, f.token)).toEqual(a);
		expect(await snapshot(f)).toEqual(saved);
	});

	it('settles a non-terminal defeat without experience or clearing the encounter', async () => {
		const f = await fixture(kind);
		controlOutcome(FightOutcome.DefenderWin);
		expect(await f.settle(f.identity, f.token)).toMatchObject({ result: false, xpEarned: 0 });
		const session = await prismaMtDungeonRunRepository.load(f.identity);
		expect(session).toMatchObject({ position: f.session.position, flags: f.session.flags, locked: false });
		expect((await snapshot(f)).dinoz.map(dinoz => dinoz.experience)).toEqual([0, 0]);
	});

	it('persists voluntary flee from the real combat engine', async () => {
		const f = await fixture(kind);
		// The archived fixture rosters lack a voluntary flee skill. Supply a real catalog monster
		// at the calculator boundary, keeping the real engine, outcome and all persistence.
		const fugitive = monsterList[Monster.TRIPOU_THE_SOFTY];
		vi.spyOn(fightService, 'calculateFightVsMonsters').mockImplementation((party, user, place, _roster, seed) =>
			calculate(party, user, place, [fugitive], seed)
		);
		const first = await f.settle(f.identity, f.token);
		const exits = first.history.filter(step => step.action === 'leave').filter(step => !step.fighter.attacker);
		expect(exits).toHaveLength(1);
		expect(first.fighters).toContainEqual(expect.objectContaining({ id: exits[0]!.fighter.id, attacker: false }));
		expect(first.result).toBe(true);
		const after = await snapshot(f);
		expect(after.receipt?.result).toEqual(first);
		expect(after.dinoz.map(dinoz => dinoz.fight)).toEqual([false, false]);
		expect(await f.settle(f.identity, f.token)).toEqual(first);
		expect(await snapshot(f)).toEqual(after);
	});

	it('persists a forced removal reported by the engine without treating it as a death', async () => {
		const f = await fixture(kind);
		vi.spyOn(fightService, 'calculateFightVsMonsters').mockImplementation((...args) => {
			const outcome = calculate(...args);
			const { id, name, type, attacker } = outcome.fighters.find(
				fighter => fighter.attacker && fighter.id === f.follower.id
			)!;
			return {
				...outcome,
				outcome: FightOutcome.DefenderWin,
				attackers: outcome.attackers.map(attacker => ({ ...attacker, hpLost: 1 })),
				steps: [...outcome.steps, { action: 'leave', fighter: { id, name, type, attacker } }]
			};
		});
		const result = await f.settle(f.identity, f.token);
		expect(result).toMatchObject({
			result: false,
			history: expect.arrayContaining([
				expect.objectContaining({ action: 'leave', fighter: expect.objectContaining({ id: f.follower.id }) })
			])
		});
		const saved = await snapshot(f);
		expect(saved.dinoz[1]).toMatchObject({ life: f.follower.life - 1, leaderId: f.leader.id, fight: false });
		expect(saved.run).not.toBeNull();
		expect(await f.settle(f.identity, f.token)).toEqual(result);
		expect(await snapshot(f)).toEqual(saved);
	});

	it.each([false, true])('preserves result and progress with dead leader (wipe=%s)', async wipe => {
		const f = await fixture(kind);
		controlOutcome(FightOutcome.DefenderWin, [f.leader.id, ...(wipe ? [f.follower.id] : [])]);
		const result = await f.settle(f.identity, f.token);
		const saved = await snapshot(f);
		expect(saved).toMatchObject({
			run: null,
			attempt: null,
			receipt: { result },
			progress: {
				stageStates: { [f.session.mapId]: { keys: f.session.keys, fog: f.session.fog, flags: f.session.flags } }
			}
		});
		expect(saved.dinoz[0]).toMatchObject({ life: 0, fight: false });
		expect(await f.settle(f.identity, f.token)).toEqual(result);
		expect(await snapshot(f)).toEqual(saved);
	});

	it.each(['reward', 'action', 'separation', 'progress', 'receipt', 'deletion'] as const)(
		'rolls back real writes on failure after %s and allows one retry',
		async phase => {
			const f = await fixture(kind);
			const wipe = phase === 'deletion';
			controlOutcome(
				wipe ? FightOutcome.DefenderWin : FightOutcome.AttackerWin,
				wipe ? [f.leader.id, f.follower.id] : [f.follower.id]
			);
			const before = await snapshot(f);
			fail.phase = phase;
			try {
				await timed(kind + ' rollback ' + phase, async () => {
					await expect(f.settle(f.identity, f.token)).rejects.toThrow('Injected after ' + phase);
				});
				expect(fail.reached).toBe(true);
			} finally {
				fail.phase = null;
			}
			expect(await snapshot(f)).toEqual(before);
			const result = await f.settle(f.identity, f.token);
			const after = await snapshot(f);
			expect(after.receipt!.result).toEqual(result);
			expect(await f.settle(f.identity, f.token)).toEqual(result);
			expect(await snapshot(f)).toEqual(after);
		}
	);

	it('never resolves a stale attempt or a legacy attempt in PROCESSING or REVIEW', async () => {
		const f = await fixture(kind);
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: { revision: f.session.revision + 1 } });
		let before = await snapshot(f);
		await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'conflict' });
		expect(await snapshot(f)).toEqual(before);
		for (const status of ['PROCESSING', 'REVIEW'] as const) {
			await prisma.mtDungeonFightAttempt.update({ where: { token: f.token }, data: { status } });
			before = await snapshot(f);
			await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({
				code: status === 'REVIEW' ? 'review-required' : 'already-processing'
			});
			expect(await snapshot(f)).toEqual(before);
		}
	});

	it('does not cascade an older uncertain attempt during a new evacuation', async () => {
		const f = await fixture(kind);
		const { mapId, scenarioIndex, pendingJson, monsterKeys, fightSeed } =
			await prisma.mtDungeonFightAttempt.findUniqueOrThrow({
				where: { token: f.token }
			});
		const older = await prisma.mtDungeonFightAttempt.create({
			data: {
				runId: f.run.id,
				mapId,
				scenarioIndex,
				pendingJson,
				monsterKeys,
				fightSeed,
				revision: f.session.revision + 1,
				status: 'REVIEW'
			}
		});
		const before = await snapshot(f);
		controlOutcome(FightOutcome.DefenderWin, [f.leader.id, f.follower.id]);
		await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'review-required' });
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonFightAttempt.findUnique({ where: { id: older.id } })).toEqual(older);
	});

	it('binds the receipt to user, leader and mode and rejects unknown tokens', async () => {
		const f = await fixture(kind);
		controlOutcome(FightOutcome.AttackerWin);
		await f.settle(f.identity, f.token);
		const before = await snapshot(f);
		const foreign = await createTestUser({ withTutorial: false });
		for (const [identity, token] of [
			[{ ...f.identity, userId: foreign.id }, f.token],
			[{ ...f.identity, leaderDinozId: f.follower.id }, f.token],
			[f.identity, randomUUID()],
			[f.identity, 'not-a-token']
		] as const) {
			await expect(f.settle(identity, token)).rejects.toMatchObject({ code: 'not-found' });
		}
		const opposite = kind === 'scenario' ? handlers.guardian : handlers.scenario;
		await expect(opposite.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'not-found' });
		expect(await snapshot(f)).toEqual(before);
	});
});

it.each(['scenario', 'guardian'] as const)(
	'recovers %s from a fresh process after automatic evacuation',
	async kind => {
		const f = await fixture(kind);
		controlOutcome(FightOutcome.DefenderWin, [f.leader.id, f.follower.id]);
		await f.settle(f.identity, f.token); // Discard the response.
		const before = await snapshot(f);
		expect(before.run).toBeNull();
		const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
		const service = kind === 'guardian' ? 'mtDungeonGuardianTrial' : 'mtDungeonFight';
		const handler = kind === 'guardian' ? 'resolveMtGuardianTrial' : 'resolveMtDungeonFight';
		const script = [
			'import { assertTestDatabase } from ' + moduleUrl('test/helpers/assert-test-database.ts'),
			'import { prisma } from ' + moduleUrl('src/prisma.ts'),
			'import { ' + handler + ' as settle } from ' + moduleUrl('src/Dungeon/Service/' + service + '.service.ts'),
			'try { await assertTestDatabase();',
			'const result = await settle(JSON.parse(process.env.J71B_IDENTITY), process.env.J71B_TOKEN);',
			'console.log("J71B_RECEIPT " + JSON.stringify(result));',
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
			{ env: { ...process.env, J71B_IDENTITY: JSON.stringify(f.identity), J71B_TOKEN: f.token }, timeout: 15_000 }
		);
		const line = stdout.split(/\r?\n/).find(line => line.startsWith('J71B_RECEIPT '));
		expect(line && JSON.parse(line.slice('J71B_RECEIPT '.length))).toEqual(before.receipt!.result);
		expect(await snapshot(f)).toEqual(before);
	},
	25_000
);

it('refuses a receipt whose purported account contradicts the surviving historical run', async () => {
	const f = await fixture('scenario');
	controlOutcome(FightOutcome.DefenderWin);
	await f.settle(f.identity, f.token);
	const other = await createTestUser({ withTutorial: false });
	const corrupted = await prisma.mtDungeonFightReceipt.update({
		where: { token: f.token },
		data: { userId: other.id }
	});
	const before = await snapshot(f);
	expect(before.run).toMatchObject({ userId: f.user.id, leaderDinozId: f.leader.id });
	await expect(f.settle({ ...f.identity, userId: other.id }, f.token)).rejects.toMatchObject({
		code: 'review-required'
	});
	await expect(f.settle(f.identity, f.token)).rejects.toMatchObject({ code: 'not-found' });
	expect(await snapshot(f)).toEqual(before);
	expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: f.token } })).toEqual(corrupted);
});

it('keeps the receipt and transfers capture identity with the Dinoz after a real market sale', async () => {
	const f = await fixture('scenario');
	controlOutcome(FightOutcome.DefenderWin, [f.follower.id]);
	const result = await f.settle(f.identity, f.token);
	// The earlier evacuation tests cover deletion within settlement. Close this fixture run so the Dinoz can be listed.
	await prisma.mtDungeonRun.delete({ where: { id: f.run.id } });
	await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
	const stored = await createCatch({ dinozId: f.leader.id, userId: f.user.id }, Monster.GOUPIGNON3, 17);
	const buyer = await createTestUser({ withTutorial: false });
	await createTestDinoz({ userId: buyer.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
	await prisma.jobDefinition.create({
		data: {
			key: MARKET_EXPIRATION_JOB_KEY,
			name: 'Expire market offers',
			type: 'INTERVAL',
			timezone: 'UTC',
			lockTimeoutS: 30,
			enabled: true
		}
	});
	const server = await buildServer({ startBackgroundJobs: false });
	try {
		await server.ready();
		const sellerHeaders = { cookie: createAuthCookie(server, f.user) };
		const buyerHeaders = { cookie: createAuthCookie(server, buyer) };
		const published = await server.inject({
			method: 'PUT',
			url: '/api/market/',
			headers: sellerHeaders,
			payload: { dinozId: f.leader.id, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		expect(published.statusCode, published.body).toBe(200);
		const { id } = published.json<{ id: number }>();
		const bid = await server.inject({
			method: 'POST',
			url: '/api/market/' + id + '/bid',
			headers: buyerHeaders,
			payload: { value: Math.ceil(MARKET_MIN_VALUE / 1_000) }
		});
		expect(bid.statusCode, bid.body).toBe(200);
		await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1_000) } });
		expect(await expireMarketOffer(id)).toBe(true);
		const claim = await server.inject({
			method: 'POST',
			url: '/api/market/' + id + '/claim',
			headers: buyerHeaders
		});
		expect(claim.statusCode, claim.body).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toMatchObject({ userId: buyer.id });
		const seller = { dinozId: f.leader.id, userId: f.user.id };
		const newOwner = { ...seller, userId: buyer.id };
		await expect(updateCatch(seller, stored.id, 6)).rejects.toThrow('not owned');
		await expect(removeCatch(seller, stored.id)).rejects.toThrow('not owned');
		await expect(createCatch(seller, Monster.GOUPIGNON3, 6)).rejects.toThrow('not owned');
		expect(await prisma.dinozCatch.findMany({ where: { dinozId: f.leader.id } })).toEqual([stored]);
		await updateCatch(newOwner, stored.id, 16);
		expect(await prisma.dinozCatch.findUniqueOrThrow({ where: { id: stored.id } })).toEqual({ ...stored, hp: 16 });
		const url = '/api/dungeon/mt/' + f.leader.id + '/fight/resolve';
		const payload = { token: f.token };
		const wrong = await server.inject({ method: 'POST', url, headers: buyerHeaders, payload });
		expect(wrong.statusCode).toBe(404);
		const original = await server.inject({ method: 'POST', url, headers: sellerHeaders, payload });
		expect(original.statusCode).toBe(200);
		expect(original.json()).toEqual(result);
		expect(await prisma.mtDungeonFightReceipt.findUniqueOrThrow({ where: { token: f.token } })).toMatchObject({
			userId: f.user.id,
			result
		});
	} finally {
		await server.close();
	}
}, 25_000);
