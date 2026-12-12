import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

type GroupSnapshot = {
	id: number;
	userId: string;
	leaderId: number | null;
	followers: Array<{ id: number; userId: string }>;
};

function fingerprint(group: GroupSnapshot): string {
	return JSON.stringify({
		id: group.id,
		userId: group.userId,
		leaderId: group.leaderId,
		followers: group.followers.map(({ id, userId }) => ({ id, userId })).sort((a, b) => a.id - b.id)
	});
}

/** Locks the account owner and every follower owner before group cleanup, then verifies the participant set. */
export async function withDinozGroupGameplayLocks<T>(
	userId: string,
	dinozId: number,
	callback: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
	const select = {
		id: true,
		userId: true,
		leaderId: true,
		followers: { select: { id: true, userId: true } }
	} as const;
	const provisional = (await prisma.dinoz.findUnique({ where: { id: dinozId }, select })) as GroupSnapshot | null;
	// AA-01: keep the callers' original distinction between a missing Dinoz and a foreign one.
	if (!provisional) {
		throw new ExpectedError('dinozNotFound', { params: { dinozId } });
	}
	if (provisional.userId !== userId) {
		throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId } });
	}
	const accountIds = [...new Set([userId, ...provisional.followers.map(follower => follower.userId)])].sort((a, b) =>
		a < b ? -1 : a > b ? 1 : 0
	);
	return prisma.$transaction(
		async tx => {
			for (const accountId of accountIds) await lockUserGameplayTransaction(tx, accountId);
			const current = (await tx.dinoz.findUnique({ where: { id: dinozId }, select })) as GroupSnapshot | null;
			if (!current || fingerprint(current) !== fingerprint(provisional)) throw new ExpectedError('invalidDinozState');
			return callback(tx);
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
}
