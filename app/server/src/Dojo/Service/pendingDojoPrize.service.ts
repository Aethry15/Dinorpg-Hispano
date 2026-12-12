import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';

import type { Prisma } from '../../../../prisma/index.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';

export async function deliverDojoItem(
	tx: Prisma.TransactionClient,
	tournamentId: string,
	userId: string,
	stage: 'qualification' | 'final',
	itemId: number,
	quantity: number
): Promise<boolean> {
	const stock = await tx.userItems.findUnique({ where: { itemId_userId: { userId, itemId } } });
	if ((stock?.quantity ?? 0) + quantity > itemList[itemId as Item].maxQuantity) {
		await tx.$executeRaw`
			INSERT INTO "PendingDojoPrize" ("tournamentId", "userId", "stage", "itemId", "quantity")
			VALUES (${tournamentId}::uuid, ${userId}::uuid, ${stage}, ${itemId}, ${quantity})
			ON CONFLICT DO NOTHING`;
		return false;
	}
	await addItemToInventory(userId, itemId, quantity, tx);
	return true;
}

export async function claimPendingDojoPrizes(tx: Prisma.TransactionClient, userId: string) {
	const prizes = await tx.$queryRaw<
		Array<{ tournamentId: string; stage: 'qualification' | 'final'; itemId: number; quantity: number }>
	>`
		SELECT "tournamentId", "stage", "itemId", "quantity" FROM "PendingDojoPrize"
		WHERE "userId" = ${userId}::uuid AND "deliveredAt" IS NULL
		ORDER BY "createdAt", "tournamentId", "stage", "itemId" FOR UPDATE`;
	for (const prize of prizes) {
		const { tournamentId, stage, itemId, quantity } = prize;
		if (!(await deliverDojoItem(tx, tournamentId, userId, stage, itemId, quantity))) continue;
		await tx.$executeRaw`
			UPDATE "PendingDojoPrize" SET "deliveredAt" = CURRENT_TIMESTAMP
			WHERE "tournamentId" = ${tournamentId}::uuid AND "userId" = ${userId}::uuid
			    AND "stage" = ${stage} AND "itemId" = ${itemId}`;
	}
}
