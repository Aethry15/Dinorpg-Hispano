import type { MtDungeonScene } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import type { MtPendingKind } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { DungeonCommand, DungeonPoint } from '@dinorpg/core/models/dungeon/dungeon.types.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';

import { api } from '../utils/http';

export interface MtDungeonGuardianVisual {
	x: number;
	y: number;
	gfx: string;
	source: 'door' | 'scenario';
}

export type MtDungeonRenderScene = Omit<MtDungeonScene, 'roomIds'>;

export interface MtDungeonPublicSession {
	mapId: string;
	position: DungeonPoint;
	revision: number;
	keyIds: number[];
	locked: boolean;
	suspended: boolean;
	pending: { kind: MtPendingKind } | null;
	boundaryAction: 'forward' | 'backward' | 'surface-exit' | null;
	runId?: string;
}

export interface MtDungeonCurrentView {
	mapId: string;
	suspended: boolean;
	revision: number;
	position: DungeonPoint;
	tower: boolean;
	scene: MtDungeonRenderScene;
	guardianSprites: MtDungeonGuardianVisual[];
	limitations?: readonly string[];
}

export interface MtDungeonEncounter {
	kind: string;
	status: string;
	mapId: string;
	revision: number;
	text?: string | null;
	messageIcon?: string | null;
	languageUsed?: string;
}

export interface MtDungeonJournalEntry {
	mapId: string;
	stage: number;
	level: number;
	icon: string | null;
	text: string;
}

export interface MtDungeonIntroduction {
	dungeonId: string;
	name: string;
	text: string;
	languageUsed: string;
}

export interface MtDungeonJournal {
	languageUsed: string;
	entries: MtDungeonJournalEntry[];
}

export interface MtDungeonWorldExitResult {
	kind: 'return' | 'complete';
	placeId: number;
	text: string;
	languageUsed: string;
}

export const MtDungeonService = {
	getIntroduction(id: number, language: string): Promise<MtDungeonIntroduction> {
		return api.get(`/dungeon/mt/${id}/introduction`, { params: { lang: language }, silent: true });
	},
	getJournal(id: number, language: string): Promise<MtDungeonJournal> {
		return api.get(`/dungeon/mt/${id}/journal`, { params: { lang: language }, silent: true });
	},
	prepareGuardianFight(id: number, revision: number): Promise<{ token: string }> {
		return api.post(`/dungeon/mt/${id}/guardian/fight/prepare`, { revision });
	},
	resolveGuardianFight(id: number, token: string): Promise<FightResult> {
		return api.post(`/dungeon/mt/${id}/guardian/fight/resolve`, { token });
	},
	/** Escape a session stranded by a pre-fix total defeat (server verifies all HP). */
	evacuateDefeatedGroup(id: number, revision: number): Promise<{ evacuated: true }> {
		return api.post(`/dungeon/mt/${id}/defeat/evacuate`, { revision });
	},
	useDungeonIrma(id: number, revision: number): Promise<{ used: number; stock: number }> {
		return api.post(`/dungeon/mt/${id}/actions/irma`, { revision });
	},
	getSession(id: number): Promise<MtDungeonPublicSession> {
		return api.get(`/dungeon/mt/${id}`, { silent: true });
	},
	leaveSuspended(
		id: number,
		runId: string,
		revision: number
	): Promise<{ placeId: number; cancelledPrepared: boolean }> {
		return api.post(`/dungeon/mt/${id}/suspended-exit`, { runId, revision });
	},
	getView(id: number): Promise<MtDungeonCurrentView> {
		return api.get(`/dungeon/mt/${id}/view`, { silent: true });
	},
	startDungeon(id: number): Promise<MtDungeonPublicSession> {
		return api.post('/dungeon/mt/start', { leaderDinozId: id });
	},
	move(
		id: number,
		revision: number,
		command: DungeonCommand
	): Promise<{
		ok: boolean;
		session: MtDungeonPublicSession;
		blockedDoor?: 'missing-key';
		requiredKey?: number;
		goldAwarded?: number;
		walletGold?: number;
		accepted?: number;
	}> {
		return api.post(`/dungeon/mt/${id}/commands`, { revision, commands: [command] }, { silent: true });
	},
	worldExit(id: number, revision: number, language: string): Promise<MtDungeonWorldExitResult> {
		return api.post(`/dungeon/mt/${id}/world/exit`, { revision, lang: language });
	},
	transition(id: number, revision: number, action: 'forward' | 'backward'): Promise<MtDungeonPublicSession> {
		return api.post(`/dungeon/mt/${id}/transition`, { revision, action });
	},
	getEncounter(id: number, language: string): Promise<{ encounter: MtDungeonEncounter | null }> {
		return api.get(`/dungeon/mt/${id}/encounter`, { params: { lang: language }, silent: true });
	},
	resolveScenario(
		id: number,
		revision: number,
		language: string
	): Promise<{
		session: MtDungeonPublicSession;
		message: string | null;
		reward: { type: string; quantity?: number };
	}> {
		return api.post(`/dungeon/mt/${id}/scenario/resolve`, { revision, lang: language });
	},
	prepareFight(id: number, revision: number): Promise<{ token: string }> {
		return api.post(`/dungeon/mt/${id}/fight/prepare`, { revision });
	},
	resolveFight(id: number, token: string): Promise<FightResult> {
		return api.post(`/dungeon/mt/${id}/fight/resolve`, { token });
	}
};
