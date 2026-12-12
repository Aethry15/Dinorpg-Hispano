import { DialogPnj } from './dialog.js';

export type DialogResponseLink = {
	id: string;
	text: string;
	confirm: boolean;
	sequenceProof?: string;
};

export type DialogPhaseResponseActions = {
	url?: string;
	startFight?: string;
	fightProof?: string;
	popup?: boolean;
	statusKey?: string;
	missionsGroup?: string;
	elementalMasterSphere?: { itemId: number };
	collectedRewardId?: number;
};

export type I18nKey = string;

export type DialogPhaseResponse = {
	dialogId: string;
	phaseId: string;
	name: I18nKey;
	text: I18nKey;
	fast: boolean;
	contextualObjective?: { text: I18nKey; remainingWaitMs?: number };
	peaceScene?: { speaker: 'antraxov' | 'grotox' | 'hindy' };
	pnj: DialogPnj;
	links: DialogResponseLink[];
	actions: DialogPhaseResponseActions;
};
