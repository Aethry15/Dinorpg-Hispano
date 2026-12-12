import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { claimBankSaving, getBankSavings } from '../Controller/bankSaving.controller.js';

type ClaimBankSavingParams = {
	id: string;
};

export async function getBankSavingsController(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user?.id;
	if (!userId) {
		return reply.status(401).send({ error: 'Unauthorized' });
	}
	const result = await getBankSavings(userId);
	return reply.send(result);
}

export function createBankSavingController() {
	throw new ExpectedError('bankSavingsClosed', { statusCode: 409 });
}

export async function claimBankSavingController(
	req: FastifyRequest<{ Params: ClaimBankSavingParams }>,
	reply: FastifyReply
) {
	const userId = req.user?.id;
	if (!userId) {
		return reply.status(401).send({ error: 'Unauthorized' });
	}
	const result = await claimBankSaving(userId, req.params.id);
	req.log.info(
		{
			category: 'economy',
			action: 'bank_saving_claimed',
			userId,
			savingId: result.saving.id,
			amount: result.saving.amount,
			interestGold: result.saving.interestGold,
			totalGold: result.saving.totalGold,
			requestId: req.id
		},
		'Bank saving claimed'
	);
	return reply.send(result);
}
