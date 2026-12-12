import { isMonislWarDialog, type MonislWarDialogId } from '@dinorpg/core/models/dialogs/data/monislWar.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import type { RuntimeDialog } from '@dinorpg/core/models/dialogs/dialogRuntime.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import {
	MonislScenarioStateError,
	readMonislScenarioState,
	transitionMonislScenarioTx
} from '../../Scenario/Service/monislScenarioState.service.js';
import { getMonislTimerStatus, startMonislCampaignTimerTx } from '../../Scenario/Service/monislTimer.service.js';
import { buildDialogContext, type DialogContext } from '../Controller/dialog.context.js';
import { assertMbeginOfferLinkProof, createMbeginOfferLinkProof } from './mbeginOfferProof.js';

export function warDialogUnavailable(): never {
	throw new ExpectedError('dialogNotAvailable', { statusCode: 409 });
}

export async function readWarDialog(tx: Prisma.TransactionClient, context: DialogContext) {
	const { dinoz, user, dialog } = context;
	if (
		!context.world.activeFeatures.has('monisl') ||
		!dinoz.statusIds.has(DinozStatusId.MONISL) ||
		dinoz.life <= 0 ||
		dinoz.placeId !== dialog.place
	)
		return null;
	const eligible = await tx.dinoz.findFirst({
		where: { id: dinoz.id, userId: user.id, state: null, concentration: null, canRename: false },
		select: { id: true }
	});
	if (!eligible) return null;
	try {
		const state = await readMonislScenarioState(tx, user.id);
		if (state.kind !== 'v2') return null;
		if (dialog.id === 'monisl_frutox_palace') {
			const completion = await tx.monislDungeonCompletion.findUnique({
				where: { userId_dungeonId: { userId: user.id, dungeonId: 'mcuzco' } },
				select: { finalMapId: true }
			});
			if (completion?.finalMapId !== 'mcuzco_2') return null;
		}
		return {
			state,
			cursed: dinoz.statusIds.has(DinozStatusId.CUSCOUZ_MALEDICTION),
			vegetox: dinoz.itemIds.has(Item.VEGETOX_COSTUME),
			goblin: dinoz.itemIds.has(Item.GOBLIN_COSTUME)
		};
	} catch (error) {
		if (error instanceof MonislScenarioStateError) return null;
		throw error;
	}
}

type WarState = NonNullable<Awaited<ReturnType<typeof readWarDialog>>>;

function canOpen(id: MonislWarDialogId, { state, cursed, vegetox, goblin }: WarState) {
	const stage = state.progression;
	switch (id) {
		case 'monisl_frutox_palace':
			return stage === 5 || stage === 6 || (!cursed && stage >= 5);
		case 'monisl_grotox_challenge':
			return stage === 7;
		case 'monisl_grotox_treaty':
			return stage >= 8 && stage <= 11;
		case 'monisl_hindy_passage':
			return stage === 9 || stage === 10;
		case 'monisl_elite_guard':
			return cursed && !vegetox && !goblin;
		case 'monisl_vegetox_palace':
			return stage === 10 || stage === 11;
	}
}

export async function canShowMonislWarDialog(tx: Prisma.TransactionClient, context: DialogContext): Promise<boolean> {
	const id = context.dialog.id;
	const war = await readWarDialog(tx, context);
	return isMonislWarDialog(id) && war !== null && canOpen(id, war);
}

function phase(
	dialog: RuntimeDialog,
	context: DialogContext,
	id: string,
	options: { choices?: readonly string[]; remainingMs?: number; fightProof?: string } = {}
): DialogPhaseResponse {
	const root = 'npc.monislWar.' + dialog.id;
	return {
		dialogId: dialog.id,
		phaseId: id,
		name: dialog.name,
		text: root + '.' + id,
		pnj: dialog.pnj,
		fast: false,
		links: (options.choices ?? []).map(link => ({
			id: link,
			text: root + '.choice.' + link,
			confirm: false,
			sequenceProof: createMbeginOfferLinkProof(context, id, link)
		})),
		...(options.remainingMs === undefined
			? {}
			: { contextualObjective: { text: 'npc.monislWar.wait', remainingWaitMs: options.remainingMs } }),
		actions: options.fightProof ? { startFight: id, fightProof: options.fightProof } : {}
	};
}

// The proof is for the historical link leading to battle, not a client-selected encounter.
export function warFightLink(dialogId: string, target: string) {
	if (dialogId === 'monisl_grotox_challenge' && target === 'fight') return { phaseId: 'euh', linkId: 'fight' };
	if (dialogId === 'monisl_elite_guard' && target === 'fight') return { phaseId: 'begin', linkId: 'fight' };
	if (dialogId === 'monisl_vegetox_palace' && target === 'come') return { phaseId: 'begin', linkId: 'come' };
	return null;
}

export function canResolveWarFight(dialogId: string, war: WarState) {
	if (dialogId === 'monisl_grotox_challenge') return war.state.progression === 7;
	if (dialogId === 'monisl_elite_guard') return war.cursed && !war.vegetox && !war.goblin;
	return dialogId === 'monisl_vegetox_palace' && [10, 11].includes(war.state.progression) && !war.vegetox;
}

const linearScenes = {
	monisl_grotox_challenge: ['begin', 'tablet', 'euh', 'fight'],
	monisl_grotox_treaty: ['begin', 'next', 'next2', 'how'],
	monisl_hindy_passage: ['begin', 'next', 'next2']
} as const;

export async function interactWithMonislWarDialog(
	tx: Prisma.TransactionClient,
	dialog: RuntimeDialog,
	params: { userId: string; dinozId: number; now?: Date; phaseId?: string; linkId?: string; sequenceProof?: string }
) {
	const id = dialog.id;
	if (!isMonislWarDialog(id)) warDialogUnavailable();
	const context = await buildDialogContext(tx, { ...params, dialog });
	const war = await readWarDialog(tx, context);
	if (!war) warDialogUnavailable();
	const { cursed, vegetox, state } = war;
	const stage = state.progression;
	const { phaseId, linkId, sequenceProof } = params;
	const advance = async (expectedStage: number, targetStage: number, operationId: string) => {
		const result = await transitionMonislScenarioTx(tx, params.userId, { expectedStage, targetStage, operationId });
		if (result.kind === 'conflict') warDialogUnavailable();
	};

	if (id === 'monisl_frutox_palace' || id === 'monisl_vegetox_palace') {
		const frutox = id === 'monisl_frutox_palace';
		const timerId = frutox ? 'frutox' : 'vegetox';
		const first = frutox ? 5 : 10;
		const clock = getMonislTimerStatus(state, timerId, context.now);
		const waiting = {
			remainingMs: stage === first + 1 && !clock.satisfied ? (clock.remainingMs ?? undefined) : undefined
		};
		const entranceChoice = clock.satisfied ? 'go' : frutox ? 'yes' : 'wait';
		if (linkId === undefined) {
			if (!canOpen(id, war)) warDialogUnavailable();
			if (frutox && !cursed) return phase(dialog, context, 'refused');
			return phase(dialog, context, 'begin', {
				...waiting,
				choices: frutox ? [entranceChoice] : ['flee', vegetox ? 'come2' : 'come']
			});
		}
		if (!phaseId || !sequenceProof) warDialogUnavailable();
		assertMbeginOfferLinkProof(context, phaseId, linkId, sequenceProof);
		if (!frutox && phaseId === 'begin' && canOpen(id, war)) {
			if (linkId === 'flee') return phase(dialog, context, 'flee');
			if (linkId === 'come' && !vegetox) return phase(dialog, context, 'come', { fightProof: sequenceProof });
			if (linkId === 'come2' && vegetox)
				return phase(dialog, context, 'come2', { ...waiting, choices: [entranceChoice] });
			warDialogUnavailable();
		}
		if (phaseId !== (frutox ? 'begin' : 'come2') || !(frutox ? cursed : vegetox)) warDialogUnavailable();
		if (linkId === 'go' && [first + 1, first + 2].includes(stage) && clock.satisfied) {
			await advance(first + 1, first + 2, 'j11-' + timerId + '-audience');
			return phase(dialog, context, 'go');
		}
		const startLink = frutox ? 'yes' : 'wait';
		if (linkId !== startLink || ![first, first + 1].includes(stage)) warDialogUnavailable();
		const started = await startMonislCampaignTimerTx(
			tx,
			params.userId,
			timerId,
			{ expectedStage: first, targetStage: first + 1, operationId: 'j11-' + timerId + '-wait' },
			context.now
		);
		if (started.kind === 'conflict') warDialogUnavailable();
		const updated = getMonislTimerStatus(await readMonislScenarioState(tx, params.userId), timerId, context.now);
		return phase(dialog, context, startLink, { remainingMs: updated.remainingMs ?? undefined });
	}

	if (!canOpen(id, war)) warDialogUnavailable();
	if (id === 'monisl_elite_guard') {
		if (linkId === undefined) return phase(dialog, context, 'begin', { choices: ['flee', 'fight'] });
		if (phaseId !== 'begin' || !sequenceProof || (linkId !== 'flee' && linkId !== 'fight')) warDialogUnavailable();
		assertMbeginOfferLinkProof(context, phaseId, linkId, sequenceProof);
		return phase(dialog, context, linkId, { fightProof: linkId === 'fight' ? sequenceProof : undefined });
	}

	const phases: readonly string[] = linearScenes[id];
	if (linkId === undefined) return phase(dialog, context, 'begin', { choices: [phases[1]!] });
	if (!phaseId || !sequenceProof) warDialogUnavailable();
	const previous = phases.indexOf(phaseId);
	if (previous < 0 || phases[previous + 1] !== linkId) warDialogUnavailable();
	assertMbeginOfferLinkProof(context, phaseId, linkId, sequenceProof);
	const next = phases[previous + 2];
	if (id === 'monisl_grotox_challenge' && linkId === 'fight')
		return phase(dialog, context, linkId, { fightProof: sequenceProof });
	if (id === 'monisl_grotox_treaty' && linkId === 'how' && stage === 8) await advance(8, 9, 'j11-grotox-treaty');
	if (id === 'monisl_hindy_passage' && linkId === 'next2' && stage === 9) await advance(9, 10, 'j11-hindy-passage');
	return phase(dialog, context, linkId, { choices: next ? [next] : [] });
}
