import { Item } from '@dinorpg/core/models/items/itemList.js';

import type { Prisma } from '../../../../prisma/index.js';

export function incrementDailyTicket(tx: Prisma.TransactionClient, userId: string) {
	return tx.userItems.upsert({
		where: { itemId_userId: { userId, itemId: Item.DAILY_TICKET } },
		create: { userId, itemId: Item.DAILY_TICKET, quantity: 1 },
		update: { quantity: { increment: 1 } }
	});
}

export async function claimDailyTicket(tx: Prisma.TransactionClient, userId: string, at: Date) {
	const day = at.toISOString().slice(0, 10);
	const advanced = await tx.$executeRaw`
		INSERT INTO "DailyTicketGrant" ("userId", "lastDay") VALUES (${userId}::uuid, ${day}::date)
		ON CONFLICT ("userId") DO UPDATE SET "lastDay" = EXCLUDED."lastDay"
		WHERE "DailyTicketGrant"."lastDay" < EXCLUDED."lastDay"`;
	if (advanced === 1) await incrementDailyTicket(tx, userId);
	return advanced === 1;
}
