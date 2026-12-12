import { GAME_RULES_VERSION, GameRulesAcceptance } from '@dinorpg/core/models/game/gameRules.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { prisma } from '../../prisma.js';
import type { AcceptGameRulesInput } from '../Schema/user.schema.js';

export async function acceptGameRules(
	req: FastifyRequest<{
		Body: AcceptGameRulesInput;
	}>,
	reply: FastifyReply
) {
	const userId = req.user.id;
	const acceptedAt = new Date();
	await prisma.user.update({
		where: {
			id: userId
		},
		data: {
			gameRulesAcceptedVersion: GAME_RULES_VERSION,
			gameRulesAcceptedAt: acceptedAt
		}
	});
	const response: GameRulesAcceptance = {
		currentVersion: GAME_RULES_VERSION,
		acceptedVersion: GAME_RULES_VERSION,
		acceptedAt: acceptedAt.toISOString(),
		required: false
	};
	return reply.send(response);
}
