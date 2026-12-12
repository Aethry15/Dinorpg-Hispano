import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

type GameplayLockTransaction = Pick<Prisma.TransactionClient, '$executeRaw'>;

const transactionLocks = new WeakMap<object, Map<string, Promise<unknown>>>();

/** Acquire the same account lock using an already-open transaction. */
export async function lockUserGameplayTransaction(tx: GameplayLockTransaction, userId: string): Promise<void> {
	const lockKey = `gameplay:${userId}`;
	let locks = transactionLocks.get(tx);
	if (!locks) {
		locks = new Map();
		transactionLocks.set(tx, locks);
	}
	const existingLock = locks.get(lockKey);
	if (existingLock) {
		await existingLock;
		return;
	}

	const acquisition = tx.$executeRaw`
		SELECT pg_advisory_xact_lock(
			hashtextextended(
				${lockKey},
				0::bigint
			)
		)
	`;
	locks.set(lockKey, acquisition);
	try {
		await acquisition;
	} catch (error) {
		locks.delete(lockKey);
		if (locks.size === 0) transactionLocks.delete(tx);
		throw error;
	}
}

/** Start a transaction, acquire the account lock, and pass that same client to the operation. */
export async function withUserGameplayTransaction<T>(
	userId: string,
	callback: (tx: Prisma.TransactionClient) => Promise<T>,
	options?: { isolationLevel?: Prisma.TransactionIsolationLevel }
): Promise<T> {
	return prisma.$transaction(
		async tx => {
			await lockUserGameplayTransaction(tx, userId);
			return callback(tx);
		},
		{
			maxWait: 5_000,
			timeout: 30_000,
			...options
		}
	);
}

export async function withUserGameplayLock<T>(userId: string, callback: () => Promise<T>): Promise<T> {
	return prisma.$transaction(
		async tx => {
			await lockUserGameplayTransaction(tx, userId);
			return callback();
		},
		{
			maxWait: 5_000,
			timeout: 30_000
		}
	);
}
