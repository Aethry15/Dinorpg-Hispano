import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { devourerGetHistoryHandler, devourerGetTerritoryHandler } from '../../Dinoz/Service/devourer.service.js';

export async function devourerRoutes(server: FastifyInstance) {
	server.get('/:placeId', { preHandler: [server.authenticate] }, devourerGetTerritoryHandler);
	server.get('/:placeId/history', { preHandler: [server.authenticate] }, devourerGetHistoryHandler);
}
