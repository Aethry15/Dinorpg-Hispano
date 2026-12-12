import { dinozStatusIdByKey } from '@dinorpg/core/models/dinoz/statusKeyMap.js';
import { ingredientList } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { itemList } from '@dinorpg/core/models/items/itemList.js';
import type { MissionDefinition } from '@dinorpg/core/models/missions/mission.js';
import type { PmiMissionReward, PmiMissionRewards } from '@dinorpg/core/models/missions/missionResponse.js';
import { rewardIdByKey } from '@dinorpg/core/models/rewards/rewardsKeyMap.js';
import { z } from 'zod';

import { GameLogType, type Prisma } from '../../../../prisma/index.js';

const key = z.string().min(1);
const id = z.number().int().positive();
const quantity = z.number().int().positive();
const rewardLogSchema = z.object({
	missionKey: key,
	group: key,
	rewards: z.object({
		userId: key,
		xp: z.number().int().nonnegative(),
		gold: z.number().int().nonnegative(),
		items: z.array(z.object({ itemKey: key, itemId: id, quantity })),
		ingredients: z.array(z.object({ ingredientKey: key, ingredientId: id, quantity })),
		collections: z.array(z.object({ collectionKey: key, rewardId: id, created: z.boolean() })),
		effects: z.array(z.object({ effectKey: key, statusId: id, action: z.enum(['add', 'remove']) }))
	})
});

const itemIds = new Map<string, number>(Object.values(itemList).map(entry => [entry.name, entry.itemId]));
const ingredientIds = new Map<string, number>(
	Object.values(ingredientList).map(entry => [entry.name, entry.ingredientId])
);

function publicNominalRewards(definition: MissionDefinition): PmiMissionReward[] {
	const rewards: PmiMissionReward[] = [];
	for (const reward of definition.rewards) {
		switch (reward.type) {
			case 'XP':
			case 'GOLD':
			case 'ITEM':
			case 'INGREDIENT':
			case 'COLLECTION':
			case 'REMOVE_EFFECT':
				rewards.push(reward);
				break;
			case 'EFFECT':
				if (!reward.hiden) rewards.push({ type: 'EFFECT', effectKey: reward.effectKey });
				break;
		}
	}
	return rewards;
}

type RewardLog = { createdAt: Date; metadata: Prisma.JsonValue };
type MissionDates = { startedAt: Date; updatedAt: Date };

export function listPmiMissionRewardLogs(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number
): Promise<RewardLog[]> {
	return tx.gameLog.findMany({
		where: { type: GameLogType.MissionFinished, userId, dinozId },
		select: { createdAt: true, metadata: true }
	});
}

function readReceivedRewards(
	definition: MissionDefinition,
	nominal: PmiMissionReward[],
	logs: RewardLog[],
	dates: MissionDates,
	userId: string
): PmiMissionReward[] | null {
	const matches = logs.filter(({ createdAt, metadata }) => {
		return (
			createdAt >= dates.startedAt &&
			createdAt >= dates.updatedAt &&
			metadata !== null &&
			typeof metadata === 'object' &&
			!Array.isArray(metadata) &&
			metadata.missionKey === definition.key
		);
	});
	const [match] = matches;
	if (!match || matches.length !== 1) return null;
	const log = rewardLogSchema.safeParse(match.metadata);
	if (!log.success || log.data.group !== definition.group || log.data.rewards.userId !== userId) return null;

	const { xp, gold, items, ingredients, collections, effects } = log.data.rewards;
	if (
		items.some(item => itemIds.get(item.itemKey) !== item.itemId) ||
		ingredients.some(ingredient => ingredientIds.get(ingredient.ingredientKey) !== ingredient.ingredientId) ||
		collections.some(collection => rewardIdByKey[collection.collectionKey] !== collection.rewardId) ||
		effects.some(effect => dinozStatusIdByKey[effect.effectKey] !== effect.statusId)
	)
		return null;

	const rewards: PmiMissionReward[] = [];
	if (xp > 0) rewards.push({ type: 'XP', value: xp });
	if (gold > 0) rewards.push({ type: 'GOLD', value: gold });
	for (const { itemKey, quantity } of items) rewards.push({ type: 'ITEM', itemKey, quantity });
	for (const { ingredientKey, quantity } of ingredients) rewards.push({ type: 'INGREDIENT', ingredientKey, quantity });
	for (const { collectionKey, created } of collections) {
		if (created) rewards.push({ type: 'COLLECTION', collectionKey });
	}
	for (const { effectKey, action } of effects) {
		const type = action === 'add' ? 'EFFECT' : 'REMOVE_EFFECT';
		if (nominal.some(reward => reward.type === type && reward.effectKey === effectKey))
			rewards.push({ type, effectKey });
	}
	return rewards;
}

export function getPmiMissionRewards(
	definition: MissionDefinition,
	logs: RewardLog[],
	dates: MissionDates,
	userId: string
): PmiMissionRewards {
	const nominal = publicNominalRewards(definition);
	return { nominal, received: readReceivedRewards(definition, nominal, logs, dates, userId) };
}
