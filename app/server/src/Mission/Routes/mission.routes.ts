import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { getDinozMissionDetailHandler } from '../Service/getDinozMissionDetail.service.js';
import { getDinozMissionGroupHandler } from '../Service/getDinozMissionGroup.service.js';
import {
	completeMissionInteractionController,
	startMissionInteractionController
} from '../Service/missionInteract.service.js';
import {
	getPmiMissionAccountOverviewHandler,
	getPmiMissionOverviewHandler
} from '../Service/pmiMissionOverview.service.js';
import { claimNpcMissionChestHandler } from '../Service/npcMissionRewards.service.js';
import { startDinozMissionHandler } from '../Service/startDinozMission.service.js';
import { stopDinozMissionHandler } from '../Service/stopDinozMission.service.js';

export async function missionsRoutes(app: FastifyInstance) {
	const pmiOptions = {
		onRequest: async (_request: FastifyRequest, reply: FastifyReply) => {
			reply.header('Cache-Control', 'private, no-store');
		},
		preHandler: [app.authenticate]
	};
	app.get('/pmi', pmiOptions, getPmiMissionAccountOverviewHandler);
	app.get<{ Params: { id: string } }>('/dinoz/:id/pmi', pmiOptions, getPmiMissionOverviewHandler);
	app.get(
		'/dinoz/:id/groups/:group',
		{
			preHandler: [app.authenticate]
		},
		getDinozMissionGroupHandler
	);
	app.get(
		'/dinoz/:id/mission/:missionKey',
		{
			preHandler: [app.authenticate]
		},
		getDinozMissionDetailHandler
	);
	app.post(
		'/dinoz/:id/mission/:missionKey/start',
		{
			preHandler: [app.authenticate]
		},
		startDinozMissionHandler
	);
	app.post(
		'/dinoz/:id/mission/:missionKey/stop',
		{
			preHandler: [app.authenticate]
		},
		stopDinozMissionHandler
	);
	app.post(
		'/dinoz/:id/mission/action/start',
		{
			preHandler: [app.authenticate]
		},
		startMissionInteractionController
	);
	app.post(
		'/dinoz/:id/mission/action/complete',
		{
			preHandler: [app.authenticate]
		},
		completeMissionInteractionController
	);
	app.post<{ Params: { id: string; group: string } }>(
		'/dinoz/:id/npc-chest/:group',
		{
			preHandler: [app.authenticate]
		},
		claimNpcMissionChestHandler
	);
}
