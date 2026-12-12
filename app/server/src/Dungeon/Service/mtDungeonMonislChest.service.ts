import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import type { ItemFiche } from '@dinorpg/core/models/items/itemFiche.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import { getItemMaxQuantity } from '../../Inventory/Service/getAllItemsData.service.js';
import type { MtDungeonArchive } from './mtDungeonArchive.service.js';
import { assertNoUnattributedMonislFlags } from './mtDungeonMonislSettlementGuards.js';

type ChestIdentity = { userId: string; dungeonId: string; mapId: string; scenarioIndex: number };
const reject = (code: string) => new ExpectedError(code, { statusCode: 409 });

/** Only call after validating the pending original object scenario under the account lock. */
export async function claimMonislDungeonChestTx(
	tx: Prisma.TransactionClient,
	archive: MtDungeonArchive,
	key: ChestIdentity,
	item: ItemFiche,
	count: number
): Promise<boolean> {
	const { userId, dungeonId, mapId, scenarioIndex } = key;
	const where = { userId_dungeonId_mapId_scenarioIndex: key };
	if (await tx.monislDungeonChestClaim.findUnique({ where, select: { claimedAt: true } })) return false;

	const definition = archive.definition(dungeonId);
	const evidence = new Map<string, { flags: Set<number>; size: number }>();
	for (const [stage, stageDefinition] of definition.stages.entries()) {
		const stageMapId = dungeonId + '_' + stage;
		const { map } = archive.configuration(stageMapId);
		const flags = new Set<number>();
		if (stageMapId === mapId) {
			const scenario = stageDefinition.scenarios[scenarioIndex];
			if (scenario?.icon !== 'chest' || scenario.kind.type !== 'object') throw reject('chest-review-required');
			for (const [level, floor] of map.levels.entries()) {
				for (const { item: tile } of floor.rooms) {
					if (tile?.kind === 'IScenario' && tile.value === scenarioIndex)
						flags.add(getMtFlagIndex(map, level, tile.x, tile.y));
				}
			}
			if (flags.size !== 1) throw reject('chest-review-required');
		}
		evidence.set(stageMapId, { flags, size: map.width * map.height * map.levels.length });
	}
	await assertNoUnattributedMonislFlags(tx, archive, userId, dungeonId, evidence, 'chest-review-required');

	// ON CONFLICT DO NOTHING keeps the enclosing PostgreSQL transaction usable.
	const inserted = await tx.monislDungeonChestClaim.createMany({ data: [key], skipDuplicates: true });
	if (inserted.count === 0) return false;

	const owner = await tx.user.findUniqueOrThrow({
		where: { id: userId },
		select: { shopKeeper: true, rewards: { select: { rewardId: true } } }
	});
	const maxQuantity = getItemMaxQuantity(owner, item);
	const inventoryKey = { userId, itemId: item.itemId };
	const current = await tx.userItems.findUnique({
		where: { itemId_userId: inventoryKey },
		select: { quantity: true }
	});
	if (count > maxQuantity || (current && (current.quantity < 0 || current.quantity > maxQuantity - count)))
		throw reject('maxQuantityInventory');

	if (!current) await tx.userItems.create({ data: { ...inventoryKey, quantity: count } });
	else {
		const result = await tx.userItems.updateMany({
			where: { ...inventoryKey, quantity: current.quantity },
			data: { quantity: { increment: count } }
		});
		if (result.count !== 1) throw reject('chest-conflict');
	}
	return true;
}
