import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../prisma/index.js';

const curse = DinozStatusId.CUSCOUZ_MALEDICTION;

type RestrictedOperation = 'sell' | 'buy' | 'delete' | 'reset' | 'reincarnate' | 'removeStatus';

export function throwDemyomRestriction(operation: RestrictedOperation): never {
	throw new ExpectedError(`demyomRestriction.${operation}`, { statusCode: 409 });
}

/** Call under the gameplay account lock, using its transaction client. */
export async function assertNoDemyomCurseTx(
	tx: Pick<Prisma.TransactionClient, 'dinozStatus'>,
	userId: string,
	operation: RestrictedOperation,
	dinozId?: number
): Promise<void> {
	const cursed = await tx.dinozStatus.findFirst({
		where: { statusId: curse, ...(dinozId === undefined ? {} : { dinozId }), dinoz: { userId } },
		select: { id: true }
	});
	if (cursed) throwDemyomRestriction(operation);
}
