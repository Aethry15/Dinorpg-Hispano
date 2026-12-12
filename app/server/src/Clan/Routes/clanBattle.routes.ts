import type { FastifyInstance } from 'fastify';

import { clanIdParamSchema } from '../Schema/clan.schema.js';
import { clanBattleDinozSchema, clanBattleMoveSchema, clanBattleParamsSchema } from '../Schema/clanBattle.schema.js';
import {
	getClanBattle,
	getClanBattleReplay,
	getClanBattles,
	joinClanBattle,
	leaveClanBattle,
	moveClanBattle
} from '../Service/clanBattle.service.js';
import { getClanChampionship, registerClanChampionship } from '../Service/clanChampionship.service.js';

export async function clanBattleRoutes(app: FastifyInstance) {
	app.get('/championship', { preHandler: app.authenticate, schema: { tags: ['ClanBattle'] } }, getClanChampionship);
	app.post(
		'/championship/register',
		{ preHandler: app.authenticate, schema: { tags: ['ClanBattle'] } },
		registerClanChampionship
	);
	app.get(
		'/clan/:clanId',
		{ preHandler: app.authenticate, schema: { tags: ['ClanBattle'], params: clanIdParamSchema } },
		getClanBattles
	);
	app.get(
		'/:battleId',
		{ preHandler: app.authenticate, schema: { tags: ['ClanBattle'], params: clanBattleParamsSchema } },
		getClanBattle
	);
	app.get(
		'/:battleId/replay',
		{ preHandler: app.authenticate, schema: { tags: ['ClanBattle'], params: clanBattleParamsSchema } },
		getClanBattleReplay
	);
	app.post(
		'/:battleId/join',
		{
			preHandler: app.authenticate,
			schema: { tags: ['ClanBattle'], params: clanBattleParamsSchema, body: clanBattleDinozSchema }
		},
		joinClanBattle
	);
	app.post(
		'/:battleId/leave',
		{
			preHandler: app.authenticate,
			schema: { tags: ['ClanBattle'], params: clanBattleParamsSchema, body: clanBattleDinozSchema }
		},
		leaveClanBattle
	);
	app.post(
		'/:battleId/move',
		{
			preHandler: app.authenticate,
			schema: { tags: ['ClanBattle'], params: clanBattleParamsSchema, body: clanBattleMoveSchema }
		},
		moveClanBattle
	);
}
