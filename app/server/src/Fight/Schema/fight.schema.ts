import { z } from 'zod';

export const processFightSchema = z.object({
	dinozId: z.number().int().min(1).max(2147483647),
	operationId: z.uuidv4().transform(value => value.toLowerCase()),
	autoReequip: z.boolean().default(false),
	mode: z.enum(['ordinary', 'special']).default('ordinary')
});

export type ProcessFightInput = z.infer<typeof processFightSchema>;

export const processFightParamsSchema = z.object({
	id: z.coerce.number().int().min(1).max(2147483647)
});

export type ProcessFightParams = z.infer<typeof processFightParamsSchema>;

export const fightReceiptRecoverySchema = z
	.object({
		kind: z.enum(['ordinary', 'guardian', 'scenario', 'tower']),
		dinozId: z.number().int().min(1).max(2147483647),
		operationId: z.uuid().transform(value => value.toLowerCase())
	})
	.strict()
	.refine(
		input => (input.kind !== 'ordinary' && input.kind !== 'tower') || z.uuidv4().safeParse(input.operationId).success,
		{
			path: ['operationId']
		}
	);

export type FightReceiptRecoveryInput = z.infer<typeof fightReceiptRecoverySchema>;

export const processFightResponseSchema = z.object({}).passthrough();

export type ProcessFightResponse = z.infer<typeof processFightResponseSchema>;
