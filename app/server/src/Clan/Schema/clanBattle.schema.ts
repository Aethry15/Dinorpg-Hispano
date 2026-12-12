import { CLAN_BATTLE_HEIGHT, CLAN_BATTLE_WIDTH } from '@dinorpg/core/models/clan/clanBattle.js';
import { z } from 'zod';

export const clanBattleParamsSchema = z.object({
	battleId: z.coerce.number().int().positive()
});

export const clanBattleDinozSchema = z.object({
	dinozId: z.number().int().positive()
});

// One cell outside the board is accepted here so that the rules answer "outside the board".
export const clanBattleMoveSchema = clanBattleDinozSchema.extend({
	x: z.number().int().min(-1).max(CLAN_BATTLE_WIDTH),
	y: z.number().int().min(-1).max(CLAN_BATTLE_HEIGHT)
});

export const createClanBattleSchema = z.object({
	leftClanId: z.number().int().positive(),
	rightClanId: z.number().int().positive(),
	startAt: z.coerce.date().optional()
});
