import { NPC_MISSION_LISTS } from '@dinorpg/core/models/missions/npcMissionRewards.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	npcMissionChestsAt,
	rewardNpcMissionListTx
} from '../../src/Mission/Service/npcMissionRewards.service.js';

const mocks = vi.hoisted(() => ({ addItem: vi.fn(), notify: vi.fn() }));
vi.mock('../../src/prisma.js', () => ({ prisma: {} }));
vi.mock('../../src/Inventory/Controller/addItem.controller.js', () => ({ addItemToInventory: mocks.addItem }));
vi.mock('../../src/Notification/Service/notification.service.js', () => ({ newNotif: mocks.notify }));

const papyKeys = NPC_MISSION_LISTS.get('papy_joe')!.missionKeys;

/** A database holding the account's potions, its one-time rewards and its Dinoz's completed missions. */
function db(state: { potions: number; rewarded: string[]; completed: Record<number, string[]>; level?: number }) {
	return {
		$executeRaw: vi.fn().mockResolvedValue(undefined),
		userItems: { findUnique: vi.fn(async () => ({ quantity: state.potions })) },
		userNpcMissionReward: {
			findUnique: vi.fn(async ({ where }: { where: { userId_group: { group: string } } }) =>
				state.rewarded.includes(where.userId_group.group) ? { id: 1 } : null
			),
			findMany: vi.fn(async ({ where }: { where: { group: { in: string[] } } }) =>
				state.rewarded.filter(group => where.group.in.includes(group)).map(group => ({ group }))
			),
			createMany: vi.fn(async ({ data }: { data: { group: string } }) => {
				if (state.rewarded.includes(data.group)) return { count: 0 };
				state.rewarded.push(data.group);
				return { count: 1 };
			})
		},
		dinozMissions: {
			findMany: vi.fn(async ({ where }: { where: { dinozId?: number; missionKey: { in: string[] } } }) =>
				Object.entries(state.completed)
					.filter(([dinozId]) => where.dinozId === undefined || Number(dinozId) === where.dinozId)
					.flatMap(([dinozId, keys]) =>
						keys.filter(key => where.missionKey.in.includes(key)).map(missionKey => ({ dinozId: Number(dinozId), missionKey }))
					)
			)
		},
		dinoz: { findUnique: vi.fn(async () => ({ name: 'Trueno', level: state.level ?? 25 })) }
	} as never;
}

const lastNotice = () => JSON.parse(mocks.notify.mock.calls.at(-1)![2]);

describe('rewards for completing an NPC mission list', () => {
	beforeEach(() => vi.clearAllMocks());

	it('gives the Dinoz potions by its level and, the first time, 300 to the account', async () => {
		const state = { potions: 0, rewarded: [] as string[], completed: { 7: papyKeys }, level: 25 };
		await rewardNpcMissionListTx(db(state), { dinozId: 7, userId: 'account', group: 'papy_joe' });
		expect(mocks.addItem.mock.calls.map(call => call[2])).toEqual([300, 50]);
		expect(state.rewarded).toEqual(['papy_joe']);
		expect(lastNotice()).toMatchObject({ dinozName: 'Trueno', dinozPotions: 50, accountPotions: 300, chestWaiting: false });
	});

	it('gives only the Dinoz potions once the account was rewarded for that NPC', async () => {
		const state = { potions: 0, rewarded: ['papy_joe'], completed: { 7: papyKeys }, level: 75 };
		await rewardNpcMissionListTx(db(state), { dinozId: 7, userId: 'account', group: 'papy_joe' });
		expect(mocks.addItem.mock.calls.map(call => call[2])).toEqual([220]);
		expect(lastNotice()).toMatchObject({ dinozPotions: 220, accountPotions: 0, chestWaiting: false });
	});

	it('keeps the 300 in the chest when they do not fit, and fits what it can of the Dinoz potions', async () => {
		const state = { potions: 980, rewarded: [] as string[], completed: { 7: papyKeys }, level: 10 };
		await rewardNpcMissionListTx(db(state), { dinozId: 7, userId: 'account', group: 'papy_joe' });
		expect(mocks.addItem.mock.calls.map(call => call[2])).toEqual([19]);
		expect(state.rewarded).toEqual([]);
		expect(lastNotice()).toMatchObject({ dinozPotions: 19, accountPotions: 0, chestWaiting: true });
	});

	it('gives nothing while the Dinoz still has missions left with the NPC', async () => {
		const state = { potions: 0, rewarded: [] as string[], completed: { 7: papyKeys.slice(1) } };
		await rewardNpcMissionListTx(db(state), { dinozId: 7, userId: 'account', group: 'papy_joe' });
		expect(mocks.addItem).not.toHaveBeenCalled();
		expect(mocks.notify).not.toHaveBeenCalled();
	});

	it('shows the chest at the NPC place to an account that completed the list and was not rewarded', async () => {
		const done = { potions: 0, rewarded: [] as string[], completed: { 7: papyKeys, 8: [] } };
		expect((await npcMissionChestsAt(db(done), 'account', PlaceEnum.PAPY_JOE)).map(list => list.group)).toEqual([
			'papy_joe'
		]);
		const rewarded = { potions: 0, rewarded: ['papy_joe'], completed: { 7: papyKeys } };
		expect(await npcMissionChestsAt(db(rewarded), 'account', PlaceEnum.PAPY_JOE)).toEqual([]);
		const unfinished = { potions: 0, rewarded: [] as string[], completed: { 7: papyKeys.slice(1) } };
		expect(await npcMissionChestsAt(db(unfinished), 'account', PlaceEnum.PAPY_JOE)).toEqual([]);
		expect(await npcMissionChestsAt(db(done), 'account', PlaceEnum.FORCEBRUT)).toEqual([]);
	});
});
