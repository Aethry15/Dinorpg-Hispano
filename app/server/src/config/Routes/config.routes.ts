import type { PublicBrandConfig, PublicGameConfig } from '@dinorpg/core/models/game/publicGameConfig.js';
import type { FastifyInstance } from 'fastify';

import {
	getActiveGameEvents,
	getCurrentGameTheme,
	isEventEndingInDays
} from '../../GameEvent/Service/gameEvent.service.js';
import { getBrandVariant } from '../Service/brandVariant.service.js';
import gameConfig from '../game.config.js';

export async function configRoutes(app: FastifyInstance) {
	app.get('/brand', async (_request, reply): Promise<PublicBrandConfig> => {
		reply.header('Cache-Control', 'no-store');
		return { variant: getBrandVariant() };
	});

	app.get('/config', async (): Promise<PublicGameConfig> => {
		return {
			appearance: {
				theme: getCurrentGameTheme()
			},
			activeEvents: getActiveGameEvents(),
			isEventLockActive: isEventEndingInDays(10),
			clanChampionshipEnabled: gameConfig.world.clanChampionshipEnabled === true
		};
	});
}
