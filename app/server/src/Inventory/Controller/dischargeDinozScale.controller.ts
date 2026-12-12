import { Item } from '@dinorpg/core/models/items/itemList.js';

import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

export async function dischargeDinozScale(dinozId: number, db: Pick<Prisma.TransactionClient, 'dinozItems'> = prisma) {
	const item = await db.dinozItems.findFirst({
		where: {
			itemId: Item.SCALE,
			dinozId
		},
		select: {
			id: true
		}
	});

	if (!item) {
		return;
	}

	await db.dinozItems.update({
		where: { id: item.id },
		data: { itemId: Item.SCALE_DISCHARGED }
	});
}
