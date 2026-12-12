import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameLogType, type Prisma } from '../../../prisma/index.js';
import {
	calculateFightVsMonsters,
	rewardFightVsMonsters,
	rewardFightVsMonstersTx
} from '../../src/Fight/Service/fight.service.js';
import * as gameEvents from '../../src/GameEvent/Service/gameEvent.service.js';
import { waitForPendingGameLogs } from '../../src/Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../src/prisma.js';
import { withUserGameplayTransaction } from '../../src/utils/database/userGameplayLock.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const fence = vi.hoisted(() => ({ locked: false, globalAccesses: [] as string[] }));

vi.mock(import('../../src/prisma.js'), async original => {
	const { prisma: actual } = await original();
	return {
		prisma: new Proxy(actual, {
			get(target, prop) {
				if (fence.locked) {
					fence.globalAccesses.push(String(prop));
					throw new Error('Unexpected global Prisma access: ' + String(prop));
				}
				return Reflect.get(target, prop, target);
			}
		})
	};
});

const options = { disableGoldReward: true, disableMonsterHuntReward: true, autoReequip: true } as const;
const timings: { label: string; ms: number }[] = [];

beforeEach(async () => {
	await cleanDatabase();
	fence.globalAccesses = [];
	const christmas = gameEvents.getActiveGameEvents(new Date('2026-12-25T12:00:00Z'));
	expect(christmas.some(event => event.event === GameEvent.CHRISTMAS)).toBe(true);
	vi.spyOn(gameEvents, 'getActiveGameEvents').mockReturnValue(christmas);
	vi.spyOn(Math, 'random').mockReturnValue(0.01);
});

afterAll(() => {
	console.info('J7.1-A transactions (includes gameplay lock, reads and commit/rollback)', JSON.stringify(timings));
});

async function fixture(dinozIds?: { primary: number; follower: number }) {
	const player = await createTestUser({ withTutorial: false });
	const clan = await prisma.clan.create({ data: { name: 'Reward clan', leaderId: player.id, langs: [] } });
	await prisma.user.update({ where: { id: player.id }, data: { clanId: clan.id } });
	const placeId = PlaceEnum.PORT_MONSTRUEUX;
	const primary = await createTestDinoz({ userId: player.id, placeId, life: 80, level: 4, name: 'Reward leader' });
	const follower = await createTestDinoz({ userId: player.id, placeId, life: 30, level: 4, name: 'Reward follower' });
	const primaryId = dinozIds?.primary ?? primary.id;
	const followerId = dinozIds?.follower ?? follower.id;
	// Reuse the first group's identities before creating any references to these rows.
	if (primary.id !== primaryId) {
		await prisma.dinoz.update({ where: { id: primary.id }, data: { id: primaryId } });
	}
	if (follower.id !== followerId) {
		await prisma.dinoz.update({ where: { id: follower.id }, data: { id: followerId } });
	}
	await prisma.dinoz.update({ where: { id: followerId }, data: { leaderId: primaryId } });
	await prisma.dinozStatus.create({ data: { dinozId: primaryId, statusId: DinozStatusId.FIRE_CHARM } });
	await prisma.dinozItems.createMany({
		data: [Item.GOBLIN_MERGUEZ, Item.SCALE].map(itemId => ({ dinozId: primaryId, itemId }))
	});
	await prisma.userItems.create({ data: { userId: player.id, itemId: Item.GOBLIN_MERGUEZ, quantity: 2 } });
	await prisma.dinozSkills.create({ data: { dinozId: primaryId, skillId: Skill.CATCH } });
	const existing = await prisma.dinozCatch.create({
		data: { dinozId: primaryId, monsterId: Monster.MINIMOUK, hp: 20 }
	});
	const dead = await prisma.dinozCatch.create({
		data: { dinozId: primaryId, monsterId: Monster.MOUKTIZ, hp: 10 }
	});
	await prisma.userScenario.create({
		data: { userId: player.id, scenarioKey: 'merguez', progression: 1, tracking: 99 }
	});
	return { userId: player.id, clanId: clan.id, placeId, primaryId, followerId, existing: existing.id, dead: dead.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function inputs(db: Prisma.TransactionClient, setup: Fixture) {
	const user = await db.user.findUniqueOrThrow({
		where: { id: setup.userId },
		select: { id: true, clanId: true, teacher: true, cooker: true, items: true }
	});
	const team = await db.dinoz.findMany({
		where: { userId: user.id },
		orderBy: { id: 'asc' },
		include: { status: true, skills: true, items: true, catches: true }
	});
	const [primary, follower] = team;
	// The Pigloo tests event rewards. The historical catalogue only permits the Goupignon capture.
	const monsters = [monsterList[Monster.PIGLOUNOU], monsterList[Monster.GOUPIGNON]];
	const actual = calculateFightVsMonsters(team, user, setup.placeId, monsters, 'j71-a-settlement');
	// Exercise settlement against a controlled engine result. This test does not test skill triggers.
	const result = {
		...actual,
		outcome: FightOutcome.AttackerWin,
		attackers: [
			{
				userId: user.id,
				dinozId: primary.id,
				hpLost: 12,
				statusGained: [DinozStatusId.WATER_CHARM],
				itemsUsed: [Item.GOBLIN_MERGUEZ, Item.SCALE],
				goldLost: 0
			},
			{ userId: user.id, dinozId: follower.id, hpLost: follower.life, statusGained: [], itemsUsed: [], goldLost: 0 }
		],
		catches: [
			{ dinozId: primary.id, monsterId: Monster.GOUPIGNON, hp: 14 },
			{ dinozId: primary.id, monsterId: Monster.MOUKTIZ, hp: 0, id: setup.dead },
			{ dinozId: primary.id, monsterId: Monster.MINIMOUK, hp: 7, id: setup.existing }
		]
	};
	return [team, monsters, result, setup.placeId, user, options] as const;
}

async function snapshot(db: Prisma.TransactionClient, { userId, clanId }: Fixture) {
	const [dinoz, items, stats, event, clan, scenario, logs, wallets] = await Promise.all([
		db.dinoz.findMany({
			where: { userId },
			orderBy: { id: 'asc' },
			select: {
				id: true,
				life: true,
				experience: true,
				level: true,
				fight: true,
				leaderId: true,
				status: { orderBy: { statusId: 'asc' }, select: { statusId: true } },
				items: { orderBy: { itemId: 'asc' }, select: { itemId: true } },
				catches: { orderBy: { monsterId: 'asc' }, select: { monsterId: true, hp: true } }
			}
		}),
		db.userItems.findMany({ where: { userId }, orderBy: { itemId: 'asc' }, select: { itemId: true, quantity: true } }),
		db.userTracking.findMany({ where: { userId }, orderBy: { stat: 'asc' }, select: { stat: true, quantity: true } }),
		db.userEventTracking.findMany({ where: { userId }, select: { eventId: true, daily: true, total: true } }),
		db.clanEventTracking.findMany({ where: { clanId }, select: { eventId: true, total: true } }),
		db.userScenario.findMany({
			where: { userId },
			orderBy: { scenarioKey: 'asc' },
			select: { scenarioKey: true, progression: true, tracking: true }
		}),
		db.gameLog.findMany({ where: { userId }, select: { type: true, dinozId: true, values: true, metadata: true } }),
		db.userWallet.findMany({ where: { userId }, orderBy: { type: 'asc' }, select: { type: true, amount: true } })
	]);
	return {
		dinoz,
		items,
		stats,
		event,
		clan,
		scenario,
		logs: logs.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
		wallets
	};
}

function injectFailure(tx: Prisma.TransactionClient, checkpoint: string) {
	return new Proxy(tx, {
		get(target, property, receiver) {
			const delegate = Reflect.get(target, property, receiver);
			if (typeof property !== 'string' || !checkpoint.startsWith(property + '.')) return delegate;
			return new Proxy(delegate, {
				get(model, method) {
					const operation = Reflect.get(model, method, model);
					if (property + '.' + String(method) !== checkpoint) return operation;
					return async (...args: unknown[]) => {
						await Reflect.apply(operation, model, args);
						throw new Error('Forced after ' + checkpoint);
					};
				}
			});
		}
	});
}

async function transactional(setup: Fixture, label: string, checkpoint?: string) {
	const start = performance.now();
	try {
		return await withUserGameplayTransaction(setup.userId, async tx => {
			const args = await inputs(tx, setup);
			// The transactional variant must read stock itself, not trust a stale caller snapshot.
			args[4].items = [];
			const client = checkpoint ? injectFailure(tx, checkpoint) : tx;
			fence.locked = true;
			try {
				const result = await rewardFightVsMonstersTx(client, ...args);
				const persisted = await snapshot(tx, setup);
				expect(persisted.logs.length).toBeGreaterThan(0);
				return { result, persisted };
			} finally {
				fence.locked = false;
			}
		});
	} finally {
		timings.push({ label, ms: Math.round(performance.now() - start) });
	}
}

function assertEffects(result: Awaited<ReturnType<typeof snapshot>>) {
	expect(result.dinoz[0]).toMatchObject({
		life: 68,
		experience: expect.any(Number),
		level: 4,
		fight: true,
		status: [{ statusId: DinozStatusId.WATER_CHARM }],
		items: expect.arrayContaining([{ itemId: Item.GOBLIN_MERGUEZ }, { itemId: Item.SCALE_DISCHARGED }]),
		catches: [
			{ monsterId: Monster.GOUPIGNON, hp: 14 },
			{ monsterId: Monster.MINIMOUK, hp: 7 }
		]
	});
	expect(result.dinoz[0].experience).toBeGreaterThan(0);
	expect(result.dinoz[1]).toMatchObject({ life: 0, level: 4, fight: true });
	expect(result.stats).toEqual(
		expect.arrayContaining([
			{ stat: StatTracking.DEATHS, quantity: 1 },
			{ stat: StatTracking.MERGUEZ, quantity: 1 }
		])
	);
	expect(result.items).toEqual(
		expect.arrayContaining([
			{ itemId: Item.GOBLIN_MERGUEZ, quantity: 1 },
			{ itemId: Item.CHRISTMAS_TICKET, quantity: 1 }
		])
	);
	expect(result.event).toEqual([{ eventId: GameEvent.CHRISTMAS, daily: 1, total: 1 }]);
	expect(result.clan).toEqual([{ eventId: GameEvent.CHRISTMAS, total: 1 }]);
	expect(result.scenario).toEqual([{ scenarioKey: 'merguez', progression: 2, tracking: 100 }]);
	expect(result.logs).toHaveLength(7);
	expect(result.logs.map(log => log.type)).toEqual(
		expect.arrayContaining([GameLogType.XPEarned, GameLogType.HPLost, GameLogType.Death, GameLogType.ItemUsed])
	);
}

describe('Dungeon fight reward transactions', () => {
	it('matches ordinary reward persistence with controlled equivalent inputs and awaits logs', async () => {
		const first = await fixture();
		const ordinary = await rewardFightVsMonsters(...(await inputs(prisma, first)));
		await waitForPendingGameLogs();
		const expected = await snapshot(prisma, first);
		assertEffects(expected);
		await cleanDatabase();
		// Fighter IDs are part of the replay and the persisted logs.
		const second = await fixture({ primary: first.primaryId, follower: first.followerId });
		const before = await snapshot(prisma, second);
		const { result, persisted } = await transactional(second, 'parity commit');
		expect(result).toEqual(ordinary);
		expect(persisted).toEqual(expected);
		expect(persisted.wallets).toEqual(before.wallets);
		await waitForPendingGameLogs();
		expect(await snapshot(prisma, second)).toEqual(persisted);
		expect(fence.globalAccesses).toEqual([]);
	});

	it.each([
		'dinoz.update',
		'dinozStatus.upsert',
		'dinozItems.delete',
		'dinozCatch.update',
		'clanEventTracking.upsert',
		'userTracking.upsert',
		'userScenario.updateMany',
		'gameLog.create'
	])('rolls everything back after %s and supports one authorized settlement', async checkpoint => {
		const setup = await fixture();
		const before = await snapshot(prisma, setup);
		await expect(transactional(setup, checkpoint + ' rollback', checkpoint)).rejects.toThrow(
			'Forced after ' + checkpoint
		);
		await waitForPendingGameLogs();
		expect(await snapshot(prisma, setup)).toEqual(before);
		const { persisted } = await transactional(setup, checkpoint + ' retry');
		expect(await snapshot(prisma, setup)).toEqual(persisted);
		assertEffects(persisted);
		expect(fence.globalAccesses).toEqual([]);
	});

	it('keeps multiple homonyms and duplicates while updating only selected persistent captures', async () => {
		const f = await fixture();
		const args = await inputs(prisma, f);
		const dinozId = args[0][0].id;
		const untouched = await prisma.dinozCatch.create({ data: { dinozId, monsterId: Monster.GOUPIGNON2, hp: 19 } });
		args[2].catches.push(
			...[Monster.GOUPIGNON, Monster.GOUPIGNON2, Monster.GOUPIGNON3, Monster.GOUPIGNON3].map((monsterId, i) => ({
				dinozId,
				monsterId,
				hp: 20 + i
			}))
		);
		await withUserGameplayTransaction(f.userId, tx => rewardFightVsMonstersTx(tx, ...args));
		expect(await prisma.dinozCatch.findUniqueOrThrow({ where: { id: untouched.id } })).toEqual(untouched);
		expect(await prisma.dinozCatch.findUnique({ where: { id: f.dead } })).toBeNull();
		expect(await prisma.dinozCatch.findUniqueOrThrow({ where: { id: f.existing } })).toMatchObject({
			dinozId,
			monsterId: Monster.MINIMOUK,
			hp: 7
		});
		const newRows = await prisma.dinozCatch.findMany({
			where: { dinozId, id: { gt: untouched.id } },
			orderBy: { id: 'asc' },
			select: { monsterId: true, hp: true }
		});
		expect(newRows).toEqual([
			{ monsterId: Monster.GOUPIGNON, hp: 14 },
			{ monsterId: Monster.GOUPIGNON, hp: 20 },
			{ monsterId: Monster.GOUPIGNON2, hp: 21 },
			{ monsterId: Monster.GOUPIGNON3, hp: 22 },
			{ monsterId: Monster.GOUPIGNON3, hp: 23 }
		]);
	});

	it('rejects a new capture with an invalid species or nonparticipant before ordinary writes', async () => {
		const f = await fixture();
		const args = await inputs(prisma, f);
		const outsider = await createTestDinoz({ userId: f.userId });
		const before = await snapshot(prisma, f);
		const dinozId = args[0][0].id;
		args[2].catches = [{ dinozId, monsterId: 'toString' as Monster, hp: 20 }];
		await expect(rewardFightVsMonsters(...args)).rejects.toThrow('Unregistered capture species');
		args[2].catches = [{ dinozId, monsterId: Monster.PIGLOUNOU, hp: 14 }];
		await expect(rewardFightVsMonsters(...args)).rejects.toThrow('Unregistered capture species');
		args[2].catches = [{ dinozId: outsider.id, monsterId: Monster.GOUPIGNON, hp: 20 }];
		await expect(rewardFightVsMonsters(...args)).rejects.toThrow('Invalid capture participant');
		expect(await snapshot(prisma, f)).toEqual(before);
	});

	it.each([20, 0])('rejects a capture ID attached to the wrong Dinoz (HP %i)', async hp => {
		const f = await fixture();
		const args = await inputs(prisma, f);
		const [leader, follower] = args[0];
		const otherAccount = await createTestUser({ withTutorial: false });
		const outsider = await createTestDinoz({ userId: otherAccount.id });
		const ownOther = await prisma.dinozCatch.create({
			data: { dinozId: follower.id, monsterId: Monster.GOUPIGNON, hp: 12 }
		});
		const foreign = await prisma.dinozCatch.create({
			data: { dinozId: outsider.id, monsterId: Monster.GOUPIGNON2, hp: 13 }
		});
		const before = await snapshot(prisma, f);
		for (const row of [ownOther, foreign]) {
			args[2].catches = [{ dinozId: leader.id, id: row.id, monsterId: Monster.GOUPIGNON, hp }];
			await expect(
				withUserGameplayTransaction(f.userId, tx => rewardFightVsMonstersTx(tx, ...args))
			).rejects.toMatchObject({ code: 'P2025' });
			expect(await prisma.dinozCatch.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
			expect(await snapshot(prisma, f)).toEqual(before);
		}
	});

	it('rejects global Prisma and unsupported gold or hunt options without writing', async () => {
		const setup = await fixture();
		const before = await snapshot(prisma, setup);
		const args = await inputs(prisma, setup);
		await expect(rewardFightVsMonstersTx(prisma, ...args)).rejects.toThrow('require a transaction client');
		await withUserGameplayTransaction(setup.userId, async tx => {
			const [team, monsters, result, place, user] = args;
			for (const key of ['disableGoldReward', 'disableMonsterHuntReward'] as const) {
				const invalid = { ...options, [key]: false } as unknown as typeof options;
				await expect(rewardFightVsMonstersTx(tx, team, monsters, result, place, user, invalid)).rejects.toThrow(
					'require gold and monster hunt rewards to be disabled'
				);
			}
		});
		expect(await snapshot(prisma, setup)).toEqual(before);
	});
});
