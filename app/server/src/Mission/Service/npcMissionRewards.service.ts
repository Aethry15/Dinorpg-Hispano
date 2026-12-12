import type { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { itemList } from '@dinorpg/core/models/items/itemList.js';
import {
	completesNpcMissionList,
	NPC_MISSION_LISTS,
	NPC_MISSIONS_ACCOUNT_POTIONS,
	npcMissionsDinozPotions,
	NPC_MISSIONS_REWARD_ITEM,
	npcMissionListsAt,
	potionsThatFit,
	type NpcMissionList
} from '@dinorpg/core/models/missions/npcMissionRewards.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Prisma } from '../../../../prisma/index.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';
import { newNotif } from '../../Notification/Service/notification.service.js';
import { lockUserGameplayTransaction, withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

type Db = Prisma.TransactionClient;

const potion = itemList[NPC_MISSIONS_REWARD_ITEM];

async function heldPotions(db: Db, userId: string): Promise<number> {
	const held = await db.userItems.findUnique({
		where: { itemId_userId: { itemId: potion.itemId, userId } },
		select: { quantity: true }
	});
	return held?.quantity ?? 0;
}

/** Marks the account's one-time reward of an NPC as given; false when it already was. */
async function markAccountRewarded(db: Db, userId: string, group: string): Promise<boolean> {
	const { count } = await db.userNpcMissionReward.createMany({ data: { userId, group }, skipDuplicates: true });
	return count === 1;
}

/**
 * Called in the transaction where a Dinoz completes a mission. If that mission was the last one the
 * Dinoz had left with its NPC, the account gets the Dinoz's potions (by its level) and, the first time one of its
 * Dinoz does it with that NPC, 300 more; a notification tells what arrived. The 300 only come whole:
 * without room for them they wait in the chest at the NPC's place. A mission can only be completed
 * once by a Dinoz, so its last one rewards it once.
 */
export async function rewardNpcMissionListTx(db: Db, params: { dinozId: number; userId: string; group: string }) {
	const list = NPC_MISSION_LISTS.get(params.group);
	if (!list) return;
	const completed = await db.dinozMissions.findMany({
		where: { dinozId: params.dinozId, isCompleted: true, missionKey: { in: list.missionKeys } },
		select: { missionKey: true }
	});
	if (!completesNpcMissionList(list.group, completed.map(mission => mission.missionKey))) return;

	const dinoz = await db.dinoz.findUnique({ where: { id: params.dinozId }, select: { name: true, level: true } });
	if (!dinoz) return;
	await lockUserGameplayTransaction(db, params.userId);
	let held = await heldPotions(db, params.userId);
	let accountPotions = 0;
	const alreadyRewarded = await db.userNpcMissionReward.findUnique({
		where: { userId_group: { userId: params.userId, group: list.group } },
		select: { id: true }
	});
	if (
		!alreadyRewarded &&
		potionsThatFit(NPC_MISSIONS_ACCOUNT_POTIONS, held, potion.maxQuantity) === NPC_MISSIONS_ACCOUNT_POTIONS &&
		(await markAccountRewarded(db, params.userId, list.group))
	) {
		await addItemToInventory(params.userId, potion.itemId, NPC_MISSIONS_ACCOUNT_POTIONS, db);
		held += NPC_MISSIONS_ACCOUNT_POTIONS;
		accountPotions = NPC_MISSIONS_ACCOUNT_POTIONS;
	}
	const dinozPotions = potionsThatFit(npcMissionsDinozPotions(dinoz.level), held, potion.maxQuantity);
	if (dinozPotions > 0) await addItemToInventory(params.userId, potion.itemId, dinozPotions, db);

	await newNotif(
		params.userId,
		NotificationType.NPC_MISSIONS_COMPLETED,
		JSON.stringify({
			dinozName: dinoz.name,
			npcNameKey: list.npcNameKey,
			dinozPotions,
			accountPotions,
			// The account's 300 did not fit: they wait in the chest at the NPC's place.
			chestWaiting: !alreadyRewarded && accountPotions === 0
		}),
		db
	);
}

/**
 * The NPC mission lists handed out at a place whose one-time reward the account can claim: one of
 * its Dinoz has completed the whole list and the account was not rewarded for it yet.
 */
export async function npcMissionChestsAt(db: Db, userId: string, place: PlaceEnum): Promise<NpcMissionList[]> {
	const lists = npcMissionListsAt(place);
	if (lists.length === 0) return [];
	const rewarded = await db.userNpcMissionReward.findMany({
		where: { userId, group: { in: lists.map(list => list.group) } },
		select: { group: true }
	});
	const open = lists.filter(list => !rewarded.some(row => row.group === list.group));
	if (open.length === 0) return [];
	const completed = await db.dinozMissions.findMany({
		where: { isCompleted: true, missionKey: { in: open.flatMap(list => list.missionKeys) }, dinoz: { userId } },
		select: { dinozId: true, missionKey: true }
	});
	const byDinoz = new Map<number, string[]>();
	for (const row of completed) byDinoz.set(row.dinozId, [...(byDinoz.get(row.dinozId) ?? []), row.missionKey]);
	return open.filter(list => [...byDinoz.values()].some(keys => completesNpcMissionList(list.group, keys)));
}

/** Opens the chest of an NPC mission list, from a Dinoz standing at the NPC's place. */
export async function claimNpcMissionChest(userId: string, dinozId: number, group: string) {
	return withUserGameplayTransaction(userId, async tx => {
		const dinoz = await tx.dinoz.findFirst({ where: { id: dinozId, userId }, select: { placeId: true } });
		if (!dinoz) throw new ExpectedError('dinozNotFound', { statusCode: 404 });
		const chest = (await npcMissionChestsAt(tx, userId, dinoz.placeId)).find(list => list.group === group);
		if (!chest) throw new ExpectedError('npcMissionChest.unavailable', { statusCode: 400 });
		const held = await heldPotions(tx, userId);
		if (potionsThatFit(NPC_MISSIONS_ACCOUNT_POTIONS, held, potion.maxQuantity) < NPC_MISSIONS_ACCOUNT_POTIONS) {
			throw new ExpectedError('npcMissionChest.inventoryFull', { statusCode: 400 });
		}
		if (!(await markAccountRewarded(tx, userId, group))) {
			throw new ExpectedError('npcMissionChest.unavailable', { statusCode: 400 });
		}
		await addItemToInventory(userId, potion.itemId, NPC_MISSIONS_ACCOUNT_POTIONS, tx);
		return { potions: NPC_MISSIONS_ACCOUNT_POTIONS, npcNameKey: chest.npcNameKey };
	});
}

export async function claimNpcMissionChestHandler(
	req: FastifyRequest<{ Params: { id: string; group: string } }>,
	reply: FastifyReply
) {
	const dinozId = Number(req.params.id);
	if (!Number.isInteger(dinozId) || dinozId <= 0) throw new ExpectedError('dinozNotFound', { statusCode: 400 });
	return reply.send(await claimNpcMissionChest(req.user.id, dinozId, req.params.group));
}
