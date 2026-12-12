import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

export function addItemToDinoz(
	dinozId: number,
	itemId: number,
	db: Pick<Prisma.TransactionClient, 'dinozItems'> = prisma
) {
	return db.dinozItems.create({
		data: {
			dinozId,
			itemId
		}
	});
}
