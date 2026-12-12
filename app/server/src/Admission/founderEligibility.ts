import type { Prisma } from '../../../prisma/index.js';

export const FOUNDER_LIMIT = 50;

export function firstFounderReceipts(tx: Prisma.TransactionClient, campaignId: string) {
	// Deleted or unlinked admissions keep their position, so account 51 never inherits a place.
	return tx.betaAdmissionReceipt.findMany({
		where: { campaignId },
		orderBy: [{ grantedAt: 'asc' }, { id: 'asc' }],
		take: FOUNDER_LIMIT,
		select: { id: true, accountId: true, userId: true }
	});
}
