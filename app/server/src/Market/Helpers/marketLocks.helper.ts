import { Prisma } from '../../../../prisma/index.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

/**
 * Acquire account locks in a stable, locale-independent order before taking
 * any market or row lock. All locks are transaction-scoped.
 */
export async function lockMarketAccountsTx(tx: Prisma.TransactionClient, userIds: Array<string | null | undefined>) {
	const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))].sort((a, b) =>
		a < b ? -1 : a > b ? 1 : 0
	);
	for (const userId of ids) {
		await lockUserGameplayTransaction(tx, userId);
	}
	return ids;
}

/** Keep the historical seller lock, always after gameplay locks. */
export async function lockMarketSellerTx(tx: Prisma.TransactionClient, sellerId: string): Promise<void> {
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${sellerId}, 0::bigint))`;
}

/** Same advisory key as the existing bid/cancel lock. */
export async function lockMarketOfferTx(tx: Prisma.TransactionClient, offerId: number): Promise<void> {
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(${offerId}::bigint)`;
}

/** Lock multiple offers deterministically, after all account locks. */
export async function lockMarketOffersTx(tx: Prisma.TransactionClient, offerIds: number[]): Promise<void> {
	for (const offerId of [...new Set(offerIds)].sort((a, b) => a - b)) {
		await lockMarketOfferTx(tx, offerId);
	}
}
