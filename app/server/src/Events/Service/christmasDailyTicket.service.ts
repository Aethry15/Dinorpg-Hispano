import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';

import type { Prisma } from '../../../../prisma/index.js';
import { getActiveGameEvents } from '../../GameEvent/Service/gameEvent.service.js';
import { prisma } from '../../prisma.js';

export async function claimChristmasDailyTicket(tx: Prisma.TransactionClient, userId: string, at: Date) {
	if (!getActiveGameEvents(at).some(event => event.event === GameEvent.CHRISTMAS)) return 'inactive';

	const player = await tx.$queryRaw<{ id: string }[]>`
		SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
	if (!player.length) return 'missing';

	const day = at.toISOString().slice(0, 10);
	const [receipt] = await tx.$queryRaw<{ granted: boolean }[]>`
		SELECT EXISTS (
			SELECT 1 FROM "ChristmasDailyTicketGrant" WHERE "userId" = ${userId}::uuid AND "day" = ${day}::date
		) AS granted`;
	if (receipt.granted) return 'alreadyGranted';

	const item = itemList[Item.CHRISTMAS_TICKET];
	const added = await tx.$executeRaw`
		INSERT INTO user_items ("userId", "itemId", quantity) VALUES (${userId}::uuid, ${item.itemId}, 1)
		ON CONFLICT ("itemId", "userId") DO UPDATE SET quantity = user_items.quantity + 1
		WHERE user_items.quantity < ${item.maxQuantity}`;
	if (!added) return 'inventoryFull';

	await tx.$executeRaw`
		INSERT INTO "ChristmasDailyTicketGrant" ("userId", "day") VALUES (${userId}::uuid, ${day}::date)`;
	return 'granted';
}

export async function grantTodayChristmasTicketsToExistingAccounts() {
	const [clock] = await prisma.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
	const at = clock.at;
	if (!getActiveGameEvents(at).some(event => event.event === GameEvent.CHRISTMAS)) {
		throw new Error('La entrega requiere que el evento de Navidad esté activo.');
	}

	const players = await prisma.user.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
	const results = {
		day: at.toISOString().slice(0, 10),
		accounts: players.length,
		granted: 0,
		alreadyGranted: 0,
		inventoryFull: 0,
		missing: 0,
		inactive: 0
	};
	for (const { id } of players) {
		const result = await prisma.$transaction(tx => claimChristmasDailyTicket(tx, id, at));
		results[result]++;
	}
	return results;
}
