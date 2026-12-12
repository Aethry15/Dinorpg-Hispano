/**
 * MT IScenario text, objects and collection settlement.
 * The French definition controls rewards. Localized XML controls the message only.
 * Unsupported collection keys remain pending. IGold, IHeal and combats have separate handlers.
 */
import { normalizeMtDungeonLanguage } from '@dinorpg/core/models/dungeon/dungeon.catalog.js';
import { mtScenarioRewardIntent } from '@dinorpg/core/models/dungeon/dungeon.scenarioReward.js';
import { settleMtDungeonInteraction } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { ItemFiche } from '@dinorpg/core/models/items/itemFiche.js';
import { itemList } from '@dinorpg/core/models/items/itemList.js';
import { rewardIdByKey } from '@dinorpg/core/models/rewards/rewardsKeyMap.js';

import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { assertMtDungeonAvailable, isMonislDungeon } from '../mtDungeonSuspension.js';
import { mtDungeonRunData, readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { claimMonislDungeonChestTx } from './mtDungeonMonislChest.service.js';
import {
	assertMonislDungeonRewardFightClear,
	assertMonislDungeonRewardParty
} from './mtDungeonMonislSettlementGuards.js';
import { getMtDungeonArchive, mtDungeonDependencies } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

export class MtDungeonScenarioSettlementError extends Error {
	constructor(public readonly code: 'not-found' | 'stale-revision' | 'unsupported-original-reward' | 'conflict') {
		super('MT dungeon scenario settlement: ' + code);
		this.name = 'MtDungeonScenarioSettlementError';
	}
}

const itemsByOriginalDisplay = new Map<string, ItemFiche>();
const duplicateDisplays = new Set<string>();
for (const item of Object.values(itemList)) {
	if (!item.display) continue;
	if (itemsByOriginalDisplay.has(item.display)) duplicateDisplays.add(item.display);
	else itemsByOriginalDisplay.set(item.display, item);
}

function resolveOriginalItem(key: string) {
	if (duplicateDisplays.has(key)) throw new MtDungeonScenarioSettlementError('unsupported-original-reward');
	const item = itemsByOriginalDisplay.get(key);
	if (!item || !Number.isSafeInteger(item.maxQuantity) || item.maxQuantity < 1)
		throw new MtDungeonScenarioSettlementError('unsupported-original-reward');
	return item;
}

/** The account gameplay lock spans the serializable transaction that commits reward and discoveries. */
export async function resolveMtDungeonScenarioReward(
	identity: MtSessionIdentity,
	expectedRevision: number,
	language: unknown
) {
	if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
		throw new MtDungeonScenarioSettlementError('stale-revision');
	return mtDungeonDependencies().withLock(identity.userId, async () => {
		const archive = getMtDungeonArchive();
		try {
			return await prisma.$transaction(
				async tx => {
					const row = await tx.mtDungeonRun.findFirst({
						where: { ...identity, leaderDinoz: { userId: identity.userId } }
					});
					if (!row) throw new MtDungeonScenarioSettlementError('not-found');
					assertMtDungeonAvailable(row.mapId);
					if (row.revision !== expectedRevision) throw new MtDungeonScenarioSettlementError('stale-revision');

					const session = readMtDungeonRunSession(row);
					const map = archive.configuration(session.mapId);
					const dungeonId = session.mapId.slice(0, session.mapId.lastIndexOf('_'));
					const original = archive.definition(dungeonId);
					const translated = archive.localizedDefinition(dungeonId, normalizeMtDungeonLanguage(language));
					const intent = mtScenarioRewardIntent({
						configuration: map,
						session,
						definition: original,
						localized: translated.definition,
						languageUsed: translated.languageUsed
					});
					const effect = intent.effect;
					let reward:
						| { type: 'none' }
						| { type: 'item'; itemId: number; quantity: number }
						| { type: 'collection'; rewardId: number } = { type: 'none' };
					if (effect.type === 'object') {
						const item = resolveOriginalItem(effect.key);
						const { userId } = identity;
						const { itemId } = item;
						if (isMonislDungeon(session.mapId)) {
							await assertMonislDungeonRewardParty(tx, identity, row.id, original.enter.place);
							await assertMonislDungeonRewardFightClear(tx, identity, row.id, dungeonId);
							const awarded = await claimMonislDungeonChestTx(
								tx,
								archive,
								{
									userId,
									dungeonId,
									mapId: session.mapId,
									scenarioIndex: intent.scenarioIndex
								},
								item,
								effect.count
							);
							if (awarded) reward = { type: 'item', itemId, quantity: effect.count };
						} else {
							// The legacy object rules outside Island still bypass the normal quantity cap.
							await tx.userItems.upsert({
								where: { itemId_userId: { itemId, userId } },
								create: { itemId, userId, quantity: effect.count },
								update: { quantity: { increment: effect.count } }
							});
							reward = { type: 'item', itemId, quantity: effect.count };
						}
					} else if (effect.type === 'collection') {
						const rewardId = rewardIdByKey[effect.key];
						if (rewardId === undefined) throw new MtDungeonScenarioSettlementError('unsupported-original-reward');
						const key = { rewardId, userId: identity.userId };
						await tx.userRewards.upsert({ where: { rewardId_userId: key }, create: key, update: {} });
						reward = { type: 'collection', rewardId };
					}

					const settled = settleMtDungeonInteraction(map, session, true);
					const changed = await tx.mtDungeonRun.updateMany({
						where: { id: row.id, ...identity, revision: session.revision, mapId: session.mapId },
						data: mtDungeonRunData(settled)
					});
					if (changed.count !== 1) throw new MtDungeonScenarioSettlementError('conflict');
					return {
						session: settled,
						message: intent.text,
						messageIcon: intent.messageIcon,
						languageUsed: intent.languageUsed,
						reward
					};
				},
				{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
			);
		} catch (error) {
			if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2002' || error.code === 'P2034'))
				throw new MtDungeonScenarioSettlementError('conflict');
			throw error;
		}
	});
}
