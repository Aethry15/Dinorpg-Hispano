import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

export async function updateDinoz(
	dinozId: number,
	dinoz: Prisma.DinozUpdateInput,
	db: Pick<Prisma.TransactionClient, 'dinoz'> = prisma
) {
	await db.dinoz.update({
		where: { id: dinozId },
		data: dinoz
	});
}

export async function updateMultipleDinoz(dinozIds: number[], dinoz: Prisma.DinozUpdateInput) {
	await prisma.dinoz.updateMany({
		where: { id: { in: dinozIds } },
		data: dinoz
	});
}

/**
 * Stored actions (the potions drunk five at a time) are used without asking: a living Dinoz that
 * has just spent its action takes the next stored one at once, so it stays free to move or fight.
 * Call it right after the action is spent. A Dinoz with nothing stored, or dead, is left as it is.
 */
export async function useStoredAction(dinozIds: number[], db: Pick<Prisma.TransactionClient, 'dinoz'> = prisma) {
	if (dinozIds.length === 0) return;
	await db.dinoz.updateMany({
		where: { id: { in: dinozIds }, fight: false, remaining: { gt: 0 }, life: { gt: 0 } },
		data: { fight: true, gather: true, remaining: { decrement: 1 } }
	});
}
