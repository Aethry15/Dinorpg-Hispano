/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-be/src/business/fightService.ts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors from 2026-02-09 through 2026-12-01.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FightProcessResult } from '@dinorpg/core/models/fight/fightResult.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';

import type { User } from '../../../../prisma/index.js';
import { generateString } from '../dinoz/displayDinoz.js';
import { createXorShift32, hashStringToInt } from '../prng.js';
import type { DinozToGetFighter, FightConfiguration, ScriptedEncounter } from './fight.mapper.js';
import { MONSTER_FIGHT_RULES } from './fight.mapper.js';
import generateFight from './generateFight.js';
import getFighters from './getFighters.js';

/**
 * @summary Calculates a fight against monsters
 * If a seed is provided, the fight will be played using said seed. If not a seed will be generated.
 * Rules are:
 * - capture is opt-in from the gameplay service
 * - stats are disabled
 *
 * The monsters are considered the defending team and in case of draw, the monsters (defenders) are considered as winners.
 *
 * @returns FightProcessResult
 **/
export function calculateFightVsMonsters(
	team: DinozToGetFighter[],
	user: Pick<User, 'id' | 'cooker'> & { clanId?: number | null },
	place: PlaceEnum,
	monsters?: MonsterFiche[],
	seed?: string,
	allies?: MonsterFiche[],
	options?: {
		canUseCapture?: boolean;
		privateFightSeed?: true;
		timeout?: number;
		timeoutVisible?: boolean;
		kabukiTotemOpening?: boolean;
		scriptedEncounter?: ScriptedEncounter;
		monislOutpostGuardCount?: number;
	}
): FightProcessResult {
	const rng_seed = seed ?? generateString(20);
	const rng = createXorShift32(hashStringToInt(rng_seed));
	const canUseCapture = MONSTER_FIGHT_RULES.canUseCapture && options?.canUseCapture === true;

	const fighters = getFighters(
		{
			dinozList: team,
			monsterList: allies ?? []
		},
		{
			dinozList: [],
			monsterList: monsters ?? []
		},
		place,
		rng,
		canUseCapture
	);

	const fightConfiguration: FightConfiguration = {
		seed: rng_seed,
		privateFightSeed: options?.privateFightSeed,
		timeout: options?.timeout,
		timeoutVisible: options?.timeoutVisible,
		kabukiTotemOpening: options?.kabukiTotemOpening,
		scriptedEncounter: options?.scriptedEncounter,
		monislOutpostGuardIds: options?.monislOutpostGuardCount
			? new Set(fighters.slice(-options.monislOutpostGuardCount).map(fighter => fighter.id))
			: undefined,

		// Flags
		rules: { ...MONSTER_FIGHT_RULES, canUseCapture },

		// Teams
		attackerHasCook: user.cooker,
		defenderHasCook: false,

		// Fighters
		initialDinozList: team,
		fighters,

		// Place
		place
	};

	return generateFight(fightConfiguration, place, rng);
}
