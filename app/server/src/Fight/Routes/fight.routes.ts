import type { FastifyInstance } from 'fastify';

import {
	type FightReceiptRecoveryInput,
	fightReceiptRecoverySchema,
	processFightParamsSchema,
	processFightResponseSchema,
	processFightSchema
} from '../Schema/fight.schema.js';
import { processDialogFightBodySchema } from '../Schema/fightDialog.schema.js';
import { processFight } from '../Service/fight.service.js';
import { processDialogFight } from '../Service/processDialogFight.service.js';
import { readFightReceipt } from '../Service/readFightReceipt.service.js';

export async function fightRoutes(app: FastifyInstance) {
	app.post<{ Body: FightReceiptRecoveryInput }>(
		'/receipt',
		{
			onRequest: async (_request, reply) => {
				reply.header('Cache-Control', 'private, no-store');
			},
			preHandler: app.authenticate,
			schema: {
				tags: ['Fight'],
				body: fightReceiptRecoverySchema,
				response: { 200: processFightResponseSchema }
			}
		},
		(req, reply) => readFightReceipt(req.user.id, req.body).then(result => reply.send(result))
	);
	app.put(
		'/:id',
		{
			preHandler: app.authenticate,
			schema: {
				tags: ['Fight'],
				params: processFightParamsSchema,
				body: processFightSchema,
				response: {
					200: processFightResponseSchema
				}
			}
		},
		processFight
	);
	app.put(
		'/dialog',
		{
			preHandler: [app.authenticate],
			schema: {
				body: processDialogFightBodySchema,
				tags: ['Fight']
			}
		},
		processDialogFight
	);
}
