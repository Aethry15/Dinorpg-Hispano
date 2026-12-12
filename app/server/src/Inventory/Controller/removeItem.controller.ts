import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

export const removeItem = async (
	userId: string,
	itemId: number,
	quantity: number,
	db: Pick<Prisma.TransactionClient, 'userItems'> = prisma
) => {
	const item = await db.userItems.update({
		where: {
			itemId_userId: {
				itemId,
				userId
			}
		},
		data: {
			quantity: {
				decrement: quantity
			}
		}
	});

	// Delete item if quantity is <= 0
	if (item.quantity <= 0) {
		await db.userItems.delete({
			where: {
				itemId_userId: {
					itemId,
					userId
				}
			}
		});
	}
};
