import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';

import type { Prisma } from '../../../../prisma/index.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';

export function isAnniversaryMonth(at: Date): boolean {
	return at.getUTCMonth() === 5;
}

export async function claimAnniversaryCandles(
	tx: Prisma.TransactionClient,
	userId: string,
	at: Date,
	recordLogin: boolean
) {
	if (!isAnniversaryMonth(at)) return;
	await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
	if (recordLogin) {
		await tx.$executeRaw`
			INSERT INTO "AnniversaryCandleGrant" ("userId", "edition", "day", "quantity")
			VALUES (${userId}::uuid, ${at.getUTCFullYear()}, 0, 5),
			       (${userId}::uuid, ${at.getUTCFullYear()}, ${at.getUTCDate()}, 1)
			ON CONFLICT ("userId", "edition", "day") DO NOTHING`;
	}
	const itemId = Item.CANDLE_CARD;
	const stock = await tx.userItems.findUnique({ where: { itemId_userId: { userId, itemId } } });
	let available = itemList[itemId].maxQuantity - (stock?.quantity ?? 0);
	if (available <= 0) return;
	const grants = await tx.$queryRaw<{ edition: number; day: number; pending: number }[]>`
		SELECT "edition", "day", ("quantity" - "delivered") AS "pending"
		FROM "AnniversaryCandleGrant"
		WHERE "userId" = ${userId}::uuid AND "delivered" < "quantity"
		ORDER BY "edition", "day"`;
	let delivered = 0;
	for (const grant of grants) {
		if (!available) break;
		const quantity = Math.min(available, grant.pending);
		await tx.$executeRaw`
			UPDATE "AnniversaryCandleGrant" SET "delivered" = "delivered" + ${quantity}
			WHERE "userId" = ${userId}::uuid AND "edition" = ${grant.edition} AND "day" = ${grant.day}`;
		delivered += quantity;
		available -= quantity;
	}
	if (delivered) await addItemToInventory(userId, itemId, delivered, tx);
}
