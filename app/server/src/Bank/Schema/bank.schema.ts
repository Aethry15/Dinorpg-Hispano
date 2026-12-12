import { z } from 'zod';

export const convertTreasureTicketsBodySchema = z.object({
	quantity: z.number().int().positive(),
	operationId: z.uuid()
});

export const claimBankSavingParamsSchema = z.object({
	id: z.string().uuid()
});
