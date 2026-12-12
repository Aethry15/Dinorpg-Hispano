import type { FastifyReply, FastifyRequest } from 'fastify';

import { bankPrices, exchangeTreasureTickets } from '../Controller/bank.controller.js';

type ExchangeRequest = FastifyRequest<{ Body: { quantity: number; operationId: string } }>;

export function getBankExchangeRateController(_req: FastifyRequest, reply: FastifyReply) {
	return reply.send(bankPrices);
}

function exchange(direction: 'BUY' | 'REDEEM') {
	return async (req: ExchangeRequest, reply: FastifyReply) => {
		const result = await exchangeTreasureTickets(req.user.id, req.body.operationId, direction, req.body.quantity);
		return reply.header('Cache-Control', 'private, no-store').send(result);
	};
}

export const buyTreasureTicketsController = exchange('BUY');
export const convertTreasureTicketsController = exchange('REDEEM');
