import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { MoneyType, OfferStatus, Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { lockMarketAccountsTx, lockMarketOffersTx } from './marketLocks.helper.js';

const cleanupInclude = {
	bids: { orderBy: { value: 'desc' as const }, select: { id: true, userId: true, value: true } }
} satisfies Prisma.OfferInclude;

type CleanupOffer = Prisma.OfferGetPayload<{ include: typeof cleanupInclude }>;
type CleanupClient = Pick<Prisma.TransactionClient, 'offer'>;
export type AccountMarketCleanupSnapshot = CleanupOffer[];

async function readAffectedOffers(client: CleanupClient, userId: string): Promise<CleanupOffer[]> {
	return client.offer.findMany({
		where: {
			OR: [
				{ sellerId: userId, status: { in: [OfferStatus.ONGOING, OfferStatus.ENDED] } },
				{ status: { in: [OfferStatus.ONGOING, OfferStatus.ENDED] }, bids: { some: { userId } } }
			]
		},
		orderBy: { id: 'asc' },
		include: cleanupInclude
	});
}

function fingerprint(offers: CleanupOffer[]) {
	return JSON.stringify(
		offers.map(offer => ({
			id: offer.id,
			status: offer.status,
			endDate: offer.endDate.toISOString(),
			sellerId: offer.sellerId,
			bids: offer.bids.map(bid => ({ id: bid.id, userId: bid.userId, value: bid.value }))
		}))
	);
}

/** Reject a reset while it would erase a legitimate, unresolved winning purchase. */
export function assertNoPendingMarketPurchaseForResetTx(
	userId: string,
	offers: AccountMarketCleanupSnapshot,
	now = new Date()
): void {
	const pending = offers.some(offer => {
		if (offer.sellerId === userId || offer.bids[0]?.userId !== userId) return false;
		return offer.status === OfferStatus.ENDED || (offer.status === OfferStatus.ONGOING && offer.endDate <= now);
	});
	if (pending) throw new ExpectedError('pendingMarketPurchaseBeforeReset');
}

/** Provisional, read-only snapshot. The authoritative read happens after all locks. */
export async function getMarketAccountCleanupSnapshot(userId: string): Promise<AccountMarketCleanupSnapshot> {
	return readAffectedOffers(prisma, userId);
}

/** Acquire every account lock first, then every offer lock, then verify the snapshot. */
export async function lockMarketAccountCleanupTx(
	tx: Prisma.TransactionClient,
	userId: string,
	provisional: AccountMarketCleanupSnapshot
): Promise<AccountMarketCleanupSnapshot> {
	const accountIds = [userId, ...provisional.flatMap(offer => [offer.sellerId, ...offer.bids.map(bid => bid.userId)])];
	await lockMarketAccountsTx(tx, accountIds);
	await lockMarketOffersTx(
		tx,
		provisional.map(offer => offer.id)
	);
	const current = await readAffectedOffers(tx, userId);
	if (fingerprint(current) !== fingerprint(provisional)) throw new ExpectedError('invalidOffer');
	return current;
}

/** Apply cleanup only after the caller has validated the account and locked its affected offers. */
export async function cleanMarketForAccountDeletionTx(
	tx: Prisma.TransactionClient,
	userId: string,
	offers: AccountMarketCleanupSnapshot,
	mode: 'delete' | 'reset'
) {
	for (const offer of offers) {
		if (offer.sellerId === userId) {
			const fundedTopBid = offer.bids[0];
			if (fundedTopBid?.userId && fundedTopBid.userId !== userId) {
				const bidderExists = await tx.user.findUnique({ where: { id: fundedTopBid.userId }, select: { id: true } });
				if (bidderExists) {
					const reimbursed = await tx.userWallet.updateMany({
						where: { userId: fundedTopBid.userId, type: MoneyType.TREASURE_TICKET },
						data: { amount: { increment: fundedTopBid.value } }
					});
					if (reimbursed.count !== 1) throw new ExpectedError('invalidOffer');
				}
			}
			const deleted = await tx.offer.deleteMany({
				where: { id: offer.id, sellerId: userId, status: offer.status }
			});
			if (deleted.count !== 1) throw new ExpectedError('invalidOffer');
			continue;
		}

		if (offer.status === OfferStatus.ONGOING) {
			const userIsFundedTopBidder = offer.bids[0]?.userId === userId;
			const removed = await tx.offerBid.deleteMany({
				where: userIsFundedTopBidder ? { offerId: offer.id } : { offerId: offer.id, userId }
			});
			if (removed.count === 0 && offer.bids.some(bid => bid.userId === userId)) {
				throw new ExpectedError('invalidOffer');
			}
			continue;
		}

		// A reset is guarded by assertNoPendingMarketPurchaseForResetTx before any cleanup.
		// Keep completed purchases and historical bids untouched here.
		if (mode === 'reset' && offer.bids[0]?.userId === userId) continue;
	}
}
