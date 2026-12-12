import { isBoundMtFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';

import type { MtDungeonFightReceipt, Prisma } from '../../../../prisma/index.js';

type Receipt = Pick<
	MtDungeonFightReceipt,
	'attemptId' | 'token' | 'runId' | 'userId' | 'leaderDinozId' | 'scenarioIndex' | 'result'
>;

/** Ownership and endpoint kind are checked by the caller before validating surviving links and content. */
export async function readBoundMtFightReceipt(
	db: Pick<Prisma.TransactionClient, 'mtDungeonFightAttempt'>,
	receipt: Receipt
): Promise<FightResult | null> {
	const originals = await db.mtDungeonFightAttempt.findMany({
		where: { OR: [{ id: receipt.attemptId }, { token: receipt.token }] },
		select: {
			id: true,
			token: true,
			runId: true,
			mapId: true,
			scenarioIndex: true,
			status: true,
			run: { select: { userId: true, leaderDinozId: true } }
		},
		take: 2
	});
	if (originals.length > 1) return null;
	const original = originals[0];
	if (
		original &&
		(original.id !== receipt.attemptId ||
			original.token !== receipt.token ||
			original.runId !== receipt.runId ||
			original.scenarioIndex !== receipt.scenarioIndex ||
			original.run.userId !== receipt.userId ||
			original.run.leaderDinozId !== receipt.leaderDinozId ||
			original.status !== 'COMPLETED')
	)
		return null;
	return isBoundMtFightReceipt(receipt.result, receipt.leaderDinozId, original?.mapId) ? receipt.result : null;
}
