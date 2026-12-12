import { type ChildProcess, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { DARK_WORLD_INVASION_MONSTER_HUNT } from '@dinorpg/core/models/monsterHunt/monsterHuntEditions.js';
import { getLevelXp } from '@dinorpg/core/utils/dinozUtils.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameLogType, type Prisma } from '../../../prisma/index.js';
import { getDinozFightDataRequest } from '../../src/Dinoz/Controller/getDinozFight.controller.js';
import { fightMonstersAtPlace } from '../../src/Fight/Service/fight.service.js';
import { waitForPendingGameLogs } from '../../src/Gamelog/Controller/gamelog.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { MonsterHuntManager } from '../../src/MonsterHunt/Controller/monsterHuntManager.controller.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import * as engine from '../../src/utils/fight/calculateFightVsMonsters.js';
import { startQueued, withAdvisoryBarrier } from '../helpers/advisoryLockBarrier.js';
import { createFixturePlayerSession } from '../helpers/player-session.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const state = vi.hoisted(() => ({ failure: '', reached: false, attempts: 0 }));
const calculate = engine.calculateFightVsMonsters;
let server: FastifyInstance;

vi.mock(import('../../src/utils/database/userGameplayLock.js'), async original => {
	const locks = await original();
	const wrap: typeof locks.withUserGameplayTransaction = (userId, operation, options) =>
		locks.withUserGameplayTransaction(
			userId,
			tx => {
				state.attempts++;
				return operation(injectFailure(tx));
			},
			options
		);
	return { ...locks, withUserGameplayTransaction: wrap };
});

function injectFailure(tx: Prisma.TransactionClient): Prisma.TransactionClient {
	if (!state.failure) return tx;
	return new Proxy(tx, {
		get(target, model) {
			const delegate = Reflect.get(target, model, target);
			if (
				typeof model !== 'string' ||
				!(
					state.failure.startsWith(model + '.') ||
					(model === 'dinoz' && ['action', 'serialization'].includes(state.failure))
				)
			)
				return delegate;
			return new Proxy(delegate, {
				get(delegate, method) {
					const operation = Reflect.get(delegate, method, delegate);
					if (typeof operation !== 'function') return operation;
					return async (...args: [{ where?: { id?: number }; data?: { fight?: boolean } }]) => {
						if (state.failure === 'serialization' && !state.reached && model === 'dinoz' && method === 'update') {
							state.reached = true;
							// Independent committed write invalidates the serializable snapshot. Prisma must raise P2034 itself.
							await prisma.dinoz.update({
								where: { id: args[0].where!.id },
								data: { name: 'Concurrent fixture name' }
							});
						}
						const result = await Reflect.apply(operation, delegate, args);
						const phase =
							model === 'dinoz' && method === 'updateMany' && args[0]?.data?.fight === false
								? 'action'
								: model + '.' + String(method);
						if (state.failure === phase) {
							state.reached = true;
							throw new Error('I2 failure after ' + phase);
						}
						return result;
					};
				}
			});
		}
	});
}

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
afterAll(async () => server.close());
afterEach(() => vi.useRealTimers());

beforeEach(async () => {
	state.failure = '';
	state.reached = false;
	state.attempts = 0;
	await cleanDatabase();
	vi.spyOn(Math, 'random').mockReturnValue(0.01);
	vi.spyOn(engine, 'calculateFightVsMonsters').mockImplementation((...args) => {
		const fight = calculate(...args);
		// Model capture output for persistence without enabling Monster Island.
		const leader = args[0][0]!;
		const selected = leader.catches[0];
		return {
			...fight,
			outcome: FightOutcome.AttackerWin,
			attackers: fight.attackers.map(attacker => ({
				...attacker,
				hpLost: 5,
				statusGained: attacker.dinozId === leader.id ? [DinozStatusId.WATER_CHARM] : [],
				itemsUsed: attacker.dinozId === leader.id ? [Item.GOBLIN_MERGUEZ] : []
			})),
			catches: [
				...(selected ? [{ id: selected.id, dinozId: leader.id, monsterId: Monster.MINIMOUK, hp: 9 }] : []),
				{ dinozId: leader.id, monsterId: Monster.GOUPIGNON3, hp: 17 }
			]
		};
	});
});

async function fixture(allRewards = true) {
	if (allRewards) vi.setSystemTime(new Date('2026-08-15T12:00:00Z'));
	const user = await createTestUser({ withTutorial: false });
	const leader = await createTestDinoz({
		userId: user.id,
		name: 'Ordinary leader',
		placeId: PlaceEnum.COLLINES_ESCARPEES,
		level: 5,
		life: 100,
		canRename: false
	});
	await prisma.dinozItems.create({ data: { dinozId: leader.id, itemId: Item.GOBLIN_MERGUEZ } });
	const selected = await prisma.dinozCatch.create({
		data: { dinozId: leader.id, monsterId: Monster.MINIMOUK, hp: 14 }
	});
	const untouched = await prisma.dinozCatch.create({
		data: { dinozId: leader.id, monsterId: Monster.GOUPIGNON2, hp: 16 }
	});
	if (allRewards) {
		await prisma.dinozMissions.create({
			data: { dinozId: leader.id, missionKey: 'kilgou', progression: 1, tracking: 0 }
		});
		const now = Date.now();
		const preset = DARK_WORLD_INVASION_MONSTER_HUNT;
		await MonsterHuntManager.createEdition({
			config: {
				...preset,
				monsters: (['goupi', 'goupi2', 'goupi3', 'wolf'] as const).map(monsterKey => ({
					...preset.monsters[0],
					monsterKey,
					lootKey: monsterKey,
					points: 5,
					dropRateBps: 10_000
				})),
				rewardTiers: [{ points: 1, rewards: [{ type: 'ITEM', itemId: Item.HOT_BREAD, quantity: 1 }] }]
			},
			startAt: new Date(now - 60_000),
			endAt: new Date(now + 60_000)
		});
	}
	return { user, leader, selected, untouched, cookie: await createFixturePlayerSession(user.id) };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function snapshot({ user, leader }: Fixture) {
	const userId = user.id;
	const dinoz = await prisma.dinoz.findUniqueOrThrow({
		where: { id: leader.id },
		select: {
			userId: true,
			life: true,
			experience: true,
			fight: true,
			status: { orderBy: { statusId: 'asc' }, select: { statusId: true } },
			items: { select: { itemId: true } },
			catches: { orderBy: { id: 'asc' }, select: { id: true, monsterId: true, hp: true } },
			missions: { select: { missionKey: true, progression: true, tracking: true } }
		}
	});
	return {
		dinoz,
		wallet: await prisma.userWallet.findMany({
			where: { userId },
			select: { type: true, amount: true },
			orderBy: { type: 'asc' }
		}),
		inventory: await prisma.userItems.findMany({
			where: { userId },
			select: { itemId: true, quantity: true },
			orderBy: { itemId: 'asc' }
		}),
		hunt: await prisma.monsterHuntParticipant.findMany({
			where: { userId },
			select: { kills: true, points: true, dailyKills: true }
		}),
		claims: await prisma.monsterHuntClaimedReward.count({ where: { participant: { userId } } }),
		notifications: await prisma.notification.findMany({ where: { userId }, select: { type: true, content: true } }),
		logs: await prisma.gameLog.findMany({ where: { userId }, select: { type: true }, orderBy: { type: 'asc' } }),
		stats: await prisma.userTracking.findMany({
			where: { userId },
			select: { stat: true, quantity: true },
			orderBy: { stat: 'asc' }
		})
	};
}

function direct(f: Fixture, operationId = randomUUID(), autoReequip?: boolean) {
	return server.inject({
		method: 'PUT',
		url: '/api/fight/' + f.leader.id,
		payload: { dinozId: f.leader.id, operationId, autoReequip },
		headers: { cookie: f.cookie }
	});
}

async function withFightProcess(mode: 'drop' | 'normal', run: (address: string, child: ChildProcess) => Promise<void>) {
	const child = fork(fileURLToPath(new URL('./helpers/direct-fight-http-process.ts', import.meta.url)), [mode], {
		execArgv: ['--import', 'tsx'],
		stdio: ['ignore', 'ignore', 'ignore', 'ipc']
	});
	const exit = once(child, 'exit');
	try {
		const [address] = await Promise.race([
			once(child, 'message', { signal: AbortSignal.timeout(20_000) }),
			exit.then(([code]) => {
				throw new Error(`Fight server exited before listening (${code})`);
			})
		]);
		if (typeof address !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(address))
			throw new Error('Invalid test address');
		await run(address, child);
	} finally {
		if (child.connected) child.send('stop');
		const timer = setTimeout(() => child.kill(), 5000);
		try {
			expect(await exit).toEqual([0, null]);
		} finally {
			clearTimeout(timer);
		}
	}
}

function readReceipt(f: Fixture, operationId: string, dinozId = f.leader.id) {
	return server.inject({
		method: 'POST',
		url: '/api/fight/receipt',
		headers: { cookie: f.cookie },
		payload: { kind: 'ordinary', dinozId, operationId }
	});
}

function assertCommitted(value: Awaited<ReturnType<typeof snapshot>>, f: Fixture) {
	expect(value.dinoz).toMatchObject({
		life: 95,
		fight: false,
		status: [{ statusId: DinozStatusId.WATER_CHARM }],
		items: []
	});
	expect(value.dinoz.experience).toBeGreaterThan(0);
	expect(value.dinoz.catches).toEqual([
		{ id: f.selected.id, monsterId: Monster.MINIMOUK, hp: 9 },
		{ id: f.untouched.id, monsterId: Monster.GOUPIGNON2, hp: 16 },
		{ id: expect.any(Number), monsterId: Monster.GOUPIGNON3, hp: 17 }
	]);
	expect(value.logs.filter(log => log.type === GameLogType.FightWon)).toHaveLength(1);
	expect(value.stats.some(row => row.stat === StatTracking.KILL_M && row.quantity > 0)).toBe(true);
}

describe('direct ordinary fight settlement', () => {
	it.each([
		[FightOutcome.AttackerWin, 'victory'],
		[FightOutcome.DefenderWin, 'defeat'],
		[FightOutcome.Tie, 'tie'],
		[FightOutcome.Timeout, 'timeout']
	] as const)('returns and replays the explicit outcome %s as %s', async (motorOutcome, outcome) => {
		const f = await fixture(false);
		const operationId = randomUUID();
		vi.spyOn(engine, 'calculateFightVsMonsters').mockImplementation((...args) => {
			const fight = calculate(...args);
			return {
				...fight,
				outcome: motorOutcome,
				catches: [],
				attackers: fight.attackers.map(attacker => ({
					...attacker,
					hpLost: 1,
					goldLost: 0,
					itemsUsed: [],
					statusGained: []
				}))
			};
		});

		const before = await snapshot(f);
		const [first, concurrent] = await Promise.all([direct(f, operationId), direct(f, operationId)]);
		expect(first.statusCode, first.body).toBe(200);
		expect(concurrent.statusCode, concurrent.body).toBe(200);
		const response = first.json();
		expect(response).toMatchObject({ result: outcome === 'victory', outcome });
		expect(concurrent.json()).toEqual(response);
		expect(await prisma.directFightReceipt.findUniqueOrThrow({ where: { operationId } })).toMatchObject({
			result: response
		});
		expect(await prisma.directFightReceipt.count()).toBe(1);
		const settled = await snapshot(f);
		expect(settled.dinoz).toMatchObject({ life: before.dinoz.life - 1, fight: false, catches: before.dinoz.catches });
		if (outcome !== 'victory') {
			expect(response).toMatchObject({ xpEarned: 0, goldEarned: 0, levelUp: false });
			expect(settled.dinoz.experience).toBe(before.dinoz.experience);
			expect(settled.wallet).toEqual(before.wallet);
		}

		expect((await direct(f, operationId)).json()).toEqual(response);
		expect(await snapshot(f)).toEqual(settled);

		// Exercise the exact legacy payload without modifying any game data outside this fixture.
		const legacy = first.json<Prisma.InputJsonObject>();
		const { outcome: _explicit, ...historical } = legacy;
		await prisma.directFightReceipt.update({ where: { operationId }, data: { result: historical } });
		const historicalReplay = await direct(f, operationId);
		expect(historicalReplay.statusCode).toBe(200);
		expect(historicalReplay.json()).toEqual(historical);
		expect(await snapshot(f)).toEqual(settled);
	});

	it.each([
		{ name: 'one Dinoz', members: [{ level: 10, experience: getLevelXp(10) - 1 }] },
		{
			name: 'two Dinoz',
			members: [
				{ level: 20, experience: getLevelXp(20) - 1 },
				{ level: 8, experience: 4 }
			]
		},
		{
			name: 'three Dinoz',
			members: [
				{ level: 16, experience: 7 },
				{ level: 22, experience: getLevelXp(22) - 1 },
				{ level: 11, experience: 14 }
			]
		},
		{
			name: 'five Dinoz including Broken Limit and maximum level',
			members: [
				{ level: 20, experience: getLevelXp(20) - 1 },
				{ level: 16, experience: 12 },
				{ level: 50, experience: 2, brokenLimit: true },
				{ level: 50, experience: 1, receivesXp: false },
				{ level: 80, experience: getLevelXp(80), receivesXp: false }
			]
		},
		{
			name: 'maximum level crossing its XP threshold',
			members: [{ level: 80, experience: getLevelXp(80) - 1 }]
		}
	])('records individual XP metadata for $name and preserves it on replay', async ({ members }) => {
		const f = await fixture(false);
		const participants = [];
		for (const [index, member] of members.entries()) {
			const { level, experience } = member;
			const dinoz =
				index === 0
					? await prisma.dinoz.update({ where: { id: f.leader.id }, data: { level, experience } })
					: await createTestDinoz({
							userId: f.user.id,
							placeId: f.leader.placeId,
							level,
							experience,
							canRename: false
						});
			if (index > 0) {
				await prisma.dinoz.update({ where: { id: dinoz.id }, data: { leaderId: f.leader.id } });
			}
			if (member.brokenLimit) {
				await prisma.dinozStatus.create({
					data: { dinozId: dinoz.id, statusId: DinozStatusId.BROKEN_LIMIT_1 }
				});
			}
			participants.push({ ...member, id: dinoz.id });
		}
		const readXp = () => prisma.dinoz.findMany({ where: { userId: f.user.id }, orderBy: { id: 'asc' } });
		const readLogs = () =>
			prisma.gameLog.findMany({
				where: { userId: f.user.id, type: GameLogType.XPEarned },
				select: { dinozId: true, values: true, metadata: true },
				orderBy: { dinozId: 'asc' }
			});
		const operationId = randomUUID();
		const first = await direct(f, operationId);
		expect(first.statusCode, first.body).toBe(200);
		const after = await readXp();
		const logs = await readLogs();
		let total = 0;
		const expectedLogs = [];
		for (const [index, member] of participants.entries()) {
			const { experience, level } = after[index]!;
			const xp = experience - member.experience;
			if (member.receivesXp === false) {
				expect(xp).toBe(0);
				continue;
			}
			expect(xp, 'XP for level ' + level).toBeGreaterThan(0);
			total += xp;
			expectedLogs.push({
				dinozId: member.id,
				values: [String(xp)],
				metadata: {
					source: 'fight',
					level,
					previousExperience: member.experience,
					newExperience: experience,
					levelup: level < 80 && experience >= getLevelXp(level)
				}
			});
		}
		expect(logs).toEqual(expectedLogs);
		expect(first.json()).toMatchObject({ xpEarned: total, levelUp: true });
		expect((await direct(f, operationId)).json()).toEqual(first.json());
		expect(await readXp()).toEqual(after);
		expect(await readLogs()).toEqual(logs);
		expect(await prisma.directFightReceipt.count()).toBe(1);
	});

	it('matches ordinary rewards, gold, hunt and mission progression and consumes one action', async () => {
		const legacy = await fixture();
		const data = await getDinozFightDataRequest(legacy.leader.id, legacy.user.id);
		if (!data) throw new Error('Missing legacy fixture');
		const ordinary = await fightMonstersAtPlace(data.dinoz, legacy.leader.placeId, data);
		await waitForPendingGameLogs();
		const wanted = await snapshot(legacy);
		expect(wanted.hunt[0]?.points).toBeGreaterThan(0);
		expect(wanted.dinoz.missions[0]?.tracking).toBeGreaterThan(0);
		expect(wanted.notifications).toHaveLength(1);
		expect(ordinary.goldEarned).toBeGreaterThan(0);
		await cleanDatabase();

		const f = await fixture();
		const response = await direct(f);
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toMatchObject({
			goldEarned: ordinary.goldEarned,
			xpEarned: ordinary.xpEarned,
			monsterHuntLoot: ordinary.monsterHuntLoot,
			monsterHuntRewards: ordinary.monsterHuntRewards
		});
		const actual = await snapshot(f);
		assertCommitted(actual, f);
		expect(actual.wallet).toEqual(wanted.wallet);
		expect(actual.hunt).toEqual(wanted.hunt);
		expect(actual.claims).toBe(wanted.claims);
		expect(actual.notifications).toEqual(wanted.notifications);
		expect(actual.inventory).toEqual(wanted.inventory);
		expect(actual.dinoz.missions).toEqual(wanted.dinoz.missions);
		for (const type of [GameLogType.GoldWon, GameLogType.XPEarned, GameLogType.ItemUsed])
			expect(actual.logs.filter(log => log.type === type)).toHaveLength(1);
	});

	it.each([
		'dinoz.update',
		'dinozStatus.upsert',
		'dinozItems.delete',
		'userWallet.update',
		'monsterHuntParticipantLoot.upsert',
		'notification.create',
		'dinozMissions.update',
		'dinozCatch.update',
		'gameLog.create',
		'action',
		'directFightReceipt.createMany'
	])('rolls back every persistent effect after %s', async point => {
		const f = await fixture();
		const before = await snapshot(f);
		state.failure = point;
		const operationId = randomUUID();
		try {
			const response = await direct(f, operationId);
			expect(response.statusCode, response.body).toBe(500);
			expect(state.reached, point).toBe(true);
			expect(state.attempts).toBe(1);
		} finally {
			state.failure = '';
		}
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.directFightReceipt.findUnique({ where: { operationId } })).toBeNull();
		if (point === 'directFightReceipt.createMany') {
			const retry = await direct(f, operationId);
			expect(retry.statusCode, retry.body).toBe(200);
			assertCommitted(await snapshot(f), f);
		}
	});

	it('retries a genuine serialization rollback and commits the ordinary effects once', async () => {
		const f = await fixture();
		const operationId = randomUUID();
		state.failure = 'serialization';
		const response = await direct(f, operationId);
		expect(response.statusCode, response.body).toBe(200);
		expect(state.reached).toBe(true);
		expect(state.attempts).toBe(2);
		expect((await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).name).toBe('Concurrent fixture name');
		const value = await snapshot(f);
		assertCommitted(value, f);
		expect(value.notifications).toHaveLength(1);
		const replay = await direct(f, operationId);
		expect(replay.json()).toEqual(response.json());
		expect(await snapshot(f)).toEqual(value);
		expect(await prisma.directFightReceipt.count()).toBe(1);
	});

	it('settles one of two requests observed waiting on a single available action', async () => {
		const f = await fixture(false);
		const key = { kind: 'gameplay', userId: f.user.id } as const;
		const results = await withAdvisoryBarrier([key], async holder => {
			const first = await startQueued(holder, key, 1, () => direct(f));
			const second = await startQueued(holder, key, 2, () => direct(f));
			await holder.release();
			return Promise.all([first.result, second.result]);
		});
		expect(results.map(r => r.statusCode).filter(code => code === 200)).toHaveLength(1);
		expect(results.find(r => r.statusCode !== 200)?.json().code).toBe('missingIrma');
		assertCommitted(await snapshot(f), f);
	});

	it('returns the original XP from a pre-calibration receipt without recalculating it', async () => {
		const f = await fixture(false);
		const operationId = randomUUID();
		const result = {
			fighters: [],
			goldEarned: 0,
			xpEarned: 17,
			levelUp: false,
			totalHpLost: 0,
			result: true,
			history: [],
			hpLost: [],
			itemsUsed: [],
			place: PlaceEnum.RUINES_DE_CUSCOUZ
		};
		await prisma.directFightReceipt.create({
			data: { operationId, userId: f.user.id, dinozId: f.leader.id, autoReequip: false, result }
		});
		const before = await snapshot(f);
		const replay = await direct(f, operationId);
		expect(replay.statusCode, replay.body).toBe(200);
		expect(replay.json()).toEqual(result);
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.directFightReceipt.findUniqueOrThrow({ where: { operationId } })).toMatchObject({ result });
		expect(engine.calculateFightVsMonsters).not.toHaveBeenCalled();
	});

	it.each([
		['truncated', { result: true }],
		[
			'unsupported version',
			{
				receiptVersion: 99,
				result: false,
				fighters: [],
				history: [],
				hpLost: [],
				itemsUsed: [],
				goldEarned: 0,
				xpEarned: 0,
				levelUp: false,
				totalHpLost: 0,
				place: PlaceEnum.COLLINES_ESCARPEES
			}
		]
	] as const)('refuses a %s durable receipt without disclosing it or settling it again', async (_kind, data) => {
		const f = await fixture(false);
		const operationId = randomUUID();
		const original = await prisma.directFightReceipt.create({
			data: {
				operationId,
				userId: f.user.id,
				dinozId: f.leader.id,
				autoReequip: false,
				result: { ...data }
			}
		});
		const encoded = () => prisma.$queryRaw<{ bytes: string }[]>`
			SELECT encode(jsonb_send("result"), 'hex') AS bytes
			FROM "DirectFightReceipt" WHERE "operationId" = ${operationId}::uuid`;
		const bytes = await encoded();
		const before = await snapshot(f);
		const thirdParty = await createTestUser({ withTutorial: false });
		const outsider = await direct({ ...f, user: thirdParty, cookie: await createFixturePlayerSession(thirdParty.id) }, operationId);
		expect(outsider.statusCode).toBe(409);
		expect(outsider.json()).toMatchObject({ code: 'fightOperationConflict' });
		for (const response of await Promise.all([direct(f, operationId), direct(f, operationId)])) {
			expect(response.statusCode).toBe(409);
			expect(response.json()).toMatchObject({ code: 'fightReceiptReviewRequired' });
			expect(response.json()).not.toHaveProperty('result');
		}
		expect(engine.calculateFightVsMonsters).not.toHaveBeenCalled();
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.directFightReceipt.findUniqueOrThrow({ where: { operationId } })).toEqual(original);
		expect(await encoded()).toEqual(bytes);
	});

	it('replays the exact result and rejects incompatible parameters without altering rewards', async () => {
		const f = await fixture();
		const operationId = randomUUID();
		const first = await direct(f, operationId);
		expect(first.statusCode, first.body).toBe(200);
		const committed = await snapshot(f);
		expect((await direct(f, operationId, false)).json()).toEqual(first.json());
		const conflict = await direct(f, operationId, true);
		expect(conflict.statusCode).toBe(409);
		expect(conflict.json().code).toBe('fightOperationConflict');
		const other = await createTestDinoz({ userId: f.user.id, placeId: f.leader.placeId });
		const otherDinoz = await direct({ ...f, leader: other }, operationId);
		expect(otherDinoz.statusCode).toBe(409);
		expect(otherDinoz.json().code).toBe('fightOperationConflict');
		expect(await snapshot(f)).toEqual(committed);
		expect(engine.calculateFightVsMonsters).toHaveBeenCalledTimes(1);
		expect(await prisma.directFightReceipt.count()).toBe(1);
	});

	it('replays the result to two overlapping requests with the same operation ID', async () => {
		const f = await fixture();
		const operationId = randomUUID();
		const key = { kind: 'gameplay', userId: f.user.id } as const;
		const [first, second] = await withAdvisoryBarrier([key], async holder => {
			const one = await startQueued(holder, key, 1, () => direct(f, operationId));
			const two = await startQueued(holder, key, 2, () => direct(f, operationId));
			await holder.release();
			return Promise.all([one.result, two.result]);
		});
		expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
		expect(first.json()).toEqual(second.json());
		expect(await prisma.directFightReceipt.count()).toBe(1);
		assertCommitted(await snapshot(f), f);
	});

	it('rejects missing, invalid and mismatched identifiers without starting a fight', async () => {
		const f = await fixture();
		const before = await snapshot(f);
		for (const payload of [
			{ dinozId: f.leader.id },
			{ dinozId: f.leader.id, operationId: 'invalid' },
			{ dinozId: f.leader.id + 1, operationId: randomUUID() }
		]) {
			const response = await server.inject({
				method: 'PUT',
				url: '/api/fight/' + f.leader.id,
				payload,
				headers: { cookie: f.cookie }
			});
			expect(response.statusCode, response.body).toBe(400);
		}
		const forcedSpecial = await server.inject({
			method: 'PUT',
			url: '/api/fight/' + f.leader.id,
			payload: { dinozId: f.leader.id, operationId: randomUUID(), mode: 'special' },
			headers: { cookie: f.cookie }
		});
		expect(forcedSpecial.statusCode).toBe(400);
		expect(await snapshot(f)).toEqual(before);
		expect(engine.calculateFightVsMonsters).not.toHaveBeenCalled();
	});

	it('keeps a legacy special fight outside ordinary settlement and refuses to fall through', async () => {
		const f = await fixture(false);
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: PlaceEnum.CHUTES_MUTANTES } });
		await prisma.dinozMissions.create({
			data: { dinozId: f.leader.id, missionKey: 'rodlif', progression: 0 }
		});
		const operationId = randomUUID();
		const before = await snapshot(f);
		const dispatch = await direct(f, operationId);
		expect(dispatch.statusCode, dispatch.body).toBe(409);
		expect(dispatch.json().code).toBe('directFightSpecial');
		expect(await snapshot(f)).toEqual(before);
		expect(engine.calculateFightVsMonsters).not.toHaveBeenCalled();
		const special = () =>
			server.inject({
				method: 'PUT',
				url: '/api/fight/' + f.leader.id,
				payload: { dinozId: f.leader.id, operationId, mode: 'special' },
				headers: { cookie: f.cookie }
			});
		const fight = await special();
		expect(fight.statusCode, fight.body).toBe(200);
		expect(await prisma.directFightReceipt.count()).toBe(0);
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { fight: true } });
		const replay = await special();
		expect(replay.statusCode, replay.body).toBe(400);
		expect(engine.calculateFightVsMonsters).toHaveBeenCalledTimes(1);
	});

	it('allows two voluntary fights with different IDs after the next action is available', async () => {
		const f = await fixture(false);
		const firstId = randomUUID();
		const secondId = randomUUID();
		expect((await direct(f, firstId)).statusCode).toBe(200);
		// The fixture restores a normal action to test independence of operation IDs.
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { fight: true } });
		expect((await direct(f, secondId)).statusCode).toBe(200);
		expect(await prisma.directFightReceipt.count()).toBe(2);
		expect(engine.calculateFightVsMonsters).toHaveBeenCalledTimes(2);
	});

	it('recovers a response lost after commit in a new server process', async () => {
		const f = await fixture(false);
		const operationId = randomUUID();
		const request = (address: string) =>
			fetch(address + '/api/fight/' + f.leader.id, {
				method: 'PUT',
				headers: { cookie: f.cookie, 'Content-Type': 'application/json' },
				body: JSON.stringify({ operationId, dinozId: f.leader.id }),
				signal: AbortSignal.timeout(10_000)
			});
		let originalPid: number | undefined;
		await withFightProcess('drop', async (address, child) => {
			originalPid = child.pid;
			await expect(request(address)).rejects.toThrow();
		});
		const receipt = await prisma.directFightReceipt.findUniqueOrThrow({ where: { operationId } });
		const committed = await snapshot(f);
		expect(committed.dinoz.fight).toBe(false);
		await withFightProcess('normal', async (address, child) => {
			expect(child.pid).not.toBe(originalPid);
			const recovery = () =>
				fetch(address + '/api/fight/receipt', {
					method: 'POST',
					headers: { cookie: f.cookie, 'Content-Type': 'application/json' },
					body: JSON.stringify({ kind: 'ordinary', operationId, dinozId: f.leader.id }),
					signal: AbortSignal.timeout(10_000)
				});
			const [replay, duplicate] = await Promise.all([recovery(), recovery()]);
			for (const response of [replay, duplicate]) {
				expect(response.status).toBe(200);
				expect(response.headers.get('cache-control')).toBe('private, no-store');
				expect(await response.json()).toEqual(receipt.result);
			}
		});
		expect(await snapshot(f)).toEqual(committed);
		expect(await prisma.directFightReceipt.count()).toBe(1);
	}, 60_000);

	it('reads only an exact ordinary reference and never settles a missing or ambiguous recovery', async () => {
		const f = await fixture(false);
		const firstId = randomUUID();
		const secondId = randomUUID();
		const uncommittedId = randomUUID();
		const before = await snapshot(f);
		expect((await readReceipt(f, uncommittedId)).json()).toMatchObject({ code: 'fightOperationUnconfirmed' });
		expect(await snapshot(f)).toEqual(before);
		expect(engine.calculateFightVsMonsters).not.toHaveBeenCalled();

		const first = await direct(f, firstId);
		expect(first.statusCode).toBe(200);
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { fight: true } });
		const second = await direct(f, secondId);
		expect(second.statusCode).toBe(200);
		const patrimony = await snapshot(f);
		const receipts = await prisma.directFightReceipt.findMany({ orderBy: { operationId: 'asc' } });
		expect(receipts).toHaveLength(2);
		const actualFirst = await readReceipt(f, firstId);
		const actualSecond = await readReceipt(f, secondId);
		expect(actualFirst.statusCode).toBe(200);
		expect(actualSecond.statusCode).toBe(200);
		expect(actualFirst.json()).toEqual(first.json());
		expect(actualSecond.json()).toEqual(second.json());
		const noReference = await server.inject({
			method: 'POST',
			url: '/api/fight/receipt',
			headers: { cookie: f.cookie },
			payload: { kind: 'ordinary', dinozId: f.leader.id }
		});
		expect(noReference.statusCode).toBe(400);
		const wrongDinoz = await readReceipt(f, firstId, f.leader.id + 1);
		const unknown = await readReceipt(f, uncommittedId);
		expect(wrongDinoz.statusCode).toBe(409);
		expect(wrongDinoz.json()).toEqual(unknown.json());
		expect(engine.calculateFightVsMonsters).toHaveBeenCalledTimes(2);
		expect(await snapshot(f)).toEqual(patrimony);
		expect(await prisma.directFightReceipt.findMany({ orderBy: { operationId: 'asc' } })).toEqual(receipts);
	});

	it('rejects the seller combat queued behind a real transfer and keeps the original receipt private', async () => {
		const f = await fixture(false);
		const operationId = randomUUID();
		const original = await direct(f, operationId);
		expect(original.statusCode, original.body).toBe(200);
		vi.mocked(engine.calculateFightVsMonsters).mockClear();
		await prisma.dinoz.update({
			where: { id: f.leader.id },
			data: { placeId: PlaceEnum.PLACE_DU_MARCHE, fight: true }
		});
		await prisma.dinozItems.deleteMany({ where: { dinozId: f.leader.id } });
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
		const sellerHeaders = { cookie: f.cookie };
		const buyerHeaders = { cookie: await createFixturePlayerSession(buyer.id) };
		const offered = await server.inject({
			method: 'PUT',
			url: '/api/market/',
			headers: sellerHeaders,
			payload: { dinozId: f.leader.id, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		expect(offered.statusCode, offered.body).toBe(200);
		const id = offered.json<{ id: number }>().id;
		const bid = await server.inject({
			method: 'POST',
			url: '/api/market/' + id + '/bid',
			headers: buyerHeaders,
			payload: { value: Math.ceil(MARKET_MIN_VALUE / 1000) }
		});
		expect(bid.statusCode, bid.body).toBe(200);
		await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
		expect(await expireMarketOffer(id)).toBe(true);

		const key = { kind: 'gameplay', userId: f.user.id } as const;
		const before = await snapshot(f);
		const [claim, attempted] = await withAdvisoryBarrier([key], async holder => {
			const first = await startQueued(holder, key, 1, () =>
				server.inject({
					method: 'POST',
					url: '/api/market/' + id + '/claim',
					headers: buyerHeaders
				})
			);
			const second = await startQueued(holder, key, 2, () => direct(f));
			await holder.release();
			return Promise.all([first.result, second.result]);
		});
		expect(claim.statusCode, claim.body).toBe(200);
		expect(attempted.statusCode).not.toBe(200);
		expect(engine.calculateFightVsMonsters).not.toHaveBeenCalled();
		await waitForPendingGameLogs();
		const after = await snapshot(f);
		expect(after.dinoz).toEqual({ ...before.dinoz, userId: buyer.id });
		const isFightLog = (log: { type: GameLogType }) =>
			log.type === GameLogType.FightWon || log.type === GameLogType.FightLost;
		expect(after.logs.filter(isFightLog)).toEqual(before.logs.filter(isFightLog));
		const buyerFixture = { ...f, user: buyer, cookie: buyerHeaders.cookie };
		const denied = await direct(buyerFixture, operationId);
		expect(denied.statusCode).toBe(409);
		expect(denied.json()).toMatchObject({ code: 'fightOperationConflict', params: {} });
		const sellerReplay = await direct(f, operationId);
		expect(sellerReplay.statusCode).toBe(200);
		expect(sellerReplay.json()).toEqual(original.json());
		const buyerRead = await readReceipt(buyerFixture, operationId);
		const sellerRead = await readReceipt(f, operationId);
		expect(buyerRead.statusCode).toBe(409);
		expect(buyerRead.json()).toMatchObject({ code: 'fightOperationUnconfirmed' });
		expect(sellerRead.statusCode).toBe(200);
		expect(sellerRead.json()).toEqual(original.json());
		expect(await snapshot(f)).toEqual(after);
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: f.leader.placeId, fight: true } });
		const buyerFight = await direct(buyerFixture);
		expect(buyerFight.statusCode, buyerFight.body).toBe(200);
		expect(engine.calculateFightVsMonsters).toHaveBeenCalledTimes(1);
		expect(await prisma.directFightReceipt.count()).toBe(2);
	});
});
