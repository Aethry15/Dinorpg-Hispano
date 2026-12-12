/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/core/src/models/clan/clanHistory.mts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors on 2026-06-13.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ClanHistoryType } from '../enums/ClanHistoryType.js';
import type { ClanBattleLoss } from './clanBattle.js';

export const CLAN_HISTORY_PAGE_SIZE = 20;

export interface ClanHistory {
	id: number;
	clanId: number;
	date: Date;
	type: ClanHistoryType;
	authorId: string | null;
	authorMessage: string;
	author: { name: string; leaderOf: { id: number } | null } | null;
}

interface ClanHistoryWar {
	id: number;
	date: Date;
	battleId: number;
	leftClan: string;
	rightClan: string;
}

export type ClanHistoryEntry =
	| (ClanHistory & { kind: 'member' })
	| (ClanHistoryWar & {
			kind: 'fight';
			attacker: string;
			defender: string;
			attackerWon: boolean;
			fighters: number;
			x: number;
			y: number;
			losses: (ClanBattleLoss & { name: string | null })[];
	  })
	| (ClanHistoryWar & { kind: 'result'; leftScore: number; rightScore: number });

export interface ClanHistoryPage {
	history: ClanHistoryEntry[];
	count: number;
}
