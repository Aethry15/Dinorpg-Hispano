import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { completeMissionInteraction, startMissionInteraction } from '../Controller/missionInteract.controller.js';

const paramsSchema = z.object({
	id: z.coerce.number()
});
const startBodySchema = z.object({
	autoReequip: z.boolean().optional(),
	operationId: z.uuid().optional()
});
const completeBodySchema = z.object({
	trigger: z.enum(['manual', 'fight_victory']).default('manual'),
	pepperStep: z
		.object({
			operationId: z.uuid(),
			missionId: z.number().int().positive(),
			missionKey: z.string(),
			progression: z.number().int().nonnegative()
		})
		.optional()
});

export async function startMissionInteractionController(req: FastifyRequest, reply: FastifyReply) {
	const { id } = paramsSchema.parse(req.params);
	const body = startBodySchema.parse(req.body ?? {});
	const result = await withUserGameplayTransaction(req.user.id, async tx => {
		await assertNoActiveMtDungeon(req.user.id, [id], tx);
		return startMissionInteraction(req.user.id, id, body.autoReequip, tx, body.operationId);
	});
	req.log.info(
		{
			category: 'mission',
			action: 'interaction_started',
			userId: req.user.id,
			dinozId: id,
			requestId: req.id
		},
		'Mission interaction started'
	);
	return reply.send(result);
}

export async function completeMissionInteractionController(req: FastifyRequest, reply: FastifyReply) {
	const { id } = paramsSchema.parse(req.params);
	const body = completeBodySchema.parse(req.body ?? {});
	const result = await withUserGameplayTransaction(req.user.id, async tx => {
		await assertNoActiveMtDungeon(req.user.id, [id], tx);
		return completeMissionInteraction({ userId: req.user.id, dinozId: id, ...body }, tx);
	});
	req.log.info(
		{
			category: 'mission',
			action: 'interaction_completed',
			userId: req.user.id,
			dinozId: id,
			trigger: body.trigger,
			requestId: req.id
		},
		'Mission interaction completed'
	);
	return reply.send(result);
}
