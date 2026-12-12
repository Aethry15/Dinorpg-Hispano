/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/core/src/models/fight/FightConfiguration.mts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors from 2026-02-09 through 2026-03-01.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ClanEggWarUse } from '@dinorpg/core/models/clan/clanEgg.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { DetailedFighter } from '@dinorpg/core/models/fight/detailedFighter.js';

import { Dinoz, DinozCatch, DinozItems, DinozSkills, DinozStatus } from '../../../../prisma/index.js';

export type DinozToGetFighter = Pick<
	Dinoz,
	| 'id'
	| 'level'
	| 'name'
	| 'life'
	| 'maxLife'
	| 'nbrUpFire'
	| 'nbrUpWood'
	| 'nbrUpWater'
	| 'nbrUpLightning'
	| 'nbrUpAir'
	| 'display'
> & {
	userId: string | null;
	items: Pick<DinozItems, 'itemId'>[];
	skills: Pick<DinozSkills, 'skillId'>[];
	status: Pick<DinozStatus, 'statusId'>[];
	catches: Pick<DinozCatch, 'id' | 'hp' | 'monsterId'>[];
	/** Clan Championship: rank of the egg the Dinoz hatched from (F to SSS), if any. */
	clanEggRank?: string | null;
	/** Clan Championship: the once-per-war gains it already spent in this war. */
	clanWarUse?: ClanEggWarUse;
};

export interface FightRules {
	castleFight: boolean;
	canUseCapture: boolean;
	enableStats: boolean;
	poisonEnabled: boolean;
	canUseEquipment: boolean;
	// Permanent means non-consumable.
	canUsePermanentEquipmentOnly: boolean;
	/** Clan Championship fight: the Dinoz gain what the rank of their egg gives. */
	clanChampionship?: boolean;
}

export const MONSTER_FIGHT_RULES: FightRules = {
	castleFight: false,
	canUseCapture: true,
	enableStats: false,
	poisonEnabled: true,
	canUseEquipment: true,
	canUsePermanentEquipmentOnly: false
};

export const DOJO_CHALLENGE_RULES: FightRules = {
	castleFight: false,
	canUseCapture: false,
	enableStats: true,
	poisonEnabled: true,
	canUseEquipment: true,
	canUsePermanentEquipmentOnly: true
};

export const STANDARD_PVP_RULES: FightRules = {
	castleFight: false,
	canUseCapture: false,
	enableStats: false,
	poisonEnabled: true,
	canUseEquipment: true,
	canUsePermanentEquipmentOnly: false
};

export const CLAN_BATTLE_RULES: FightRules = {
	...STANDARD_PVP_RULES,
	clanChampionship: true
};

export type ScriptedEncounter =
	'kabuki_yakuzi_forges' | 'kabuki_yakuzi_gorges' | 'kabuki_igor_corail' | 'monisl_grotox';

export interface FightConfiguration {
	/** Historical MT story encounter; intentionally opt-in. */
	scriptedEncounter?: ScriptedEncounter;
	monislOutpostGuardIds?: ReadonlySet<number>;
	// Seed
	seed: string;
	/** Keep this seed in server calculation and omit it from diagnostics. */
	privateFightSeed?: true;
	// (Optional) Timeout, forces the fight to end after some time has elapsed
	timeout?: number;
	// (Optional) Whether the timeout bar is visually displayed (defaults to true)
	timeoutVisible?: boolean;
	// rules
	rules: FightRules;
	// Teams
	attackerHasCook: boolean;
	defenderHasCook: boolean;
	// Fighters
	initialDinozList: DinozToGetFighter[];
	fighters: DetailedFighter[];
	/** Dynamic MT onStartFight entrance for Totem Island only. */
	kabukiTotemOpening?: boolean;
	// Place
	place: PlaceEnum;
}
