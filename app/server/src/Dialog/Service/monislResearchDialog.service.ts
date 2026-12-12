import { createHash } from 'node:crypto';

import {
	MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID,
	MONISL_HINDY_CUSCOUZ_DIALOG_ID,
	MONISL_HINDY_DIALOG_ID
} from '@dinorpg/core/models/dialogs/data/monislResearch.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import type { RuntimeDialog } from '@dinorpg/core/models/dialogs/dialogRuntime.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { Ingredient } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { MBEGIN_SCENARIO_KEY, MBEGIN_STAGE } from '@dinorpg/core/models/scenarios/data/mbeginScenario.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import {
	MonislScenarioStateError,
	patchMonislScenarioStateTx,
	readMonislScenarioState,
	transitionMonislScenarioTx,
	validateMbeginProgressionCoherence
} from '../../Scenario/Service/monislScenarioState.service.js';
import { getMonislTimerStatus, startMonislCampaignTimerTx } from '../../Scenario/Service/monislTimer.service.js';
import { buildDialogContext, type DialogContext } from '../Controller/dialog.context.js';
import { assertMbeginOfferLinkProof, createMbeginOfferLinkProof } from './mbeginOfferProof.js';

const artifacts = {
	art1: { ingredientId: Ingredient.VIEIL_ANNEAU_PRECIEUX, advances: true },
	art2: { ingredientId: Ingredient.CALICE_CISELE, advances: true },
	art3: { ingredientId: Ingredient.COLLIER_KARAT, advances: true },
	art: { ingredientId: Ingredient.SILEX_TAILLE, advances: false },
	artu: { ingredientId: Ingredient.FRAGMENT_DE_TEXTE_ANCIEN, advances: false }
} as const;
type Artifact = keyof typeof artifacts;
const artifactKeys: readonly Artifact[] = ['art', 'artu', 'art1', 'art2', 'art3'];
const translation = 'npc.monislResearch.';

type Conversation = Readonly<Record<string, Readonly<Record<string, string>>>>;
const forest: Conversation = {
	forest: { who: 'who', what: 'what', where: 'where' },
	who: { what: 'what', where: 'where' },
	what: { who: 'who', where: 'where' },
	where: { who: 'who', what: 'what', cuz: 'cuz' },
	cuz: { treasures: 'treasure' },
	treasure: { askProposal: 'proposal' },
	proposal: { askDetails: 'partnership' },
	partnership: { accept: 'mayincaRoute', decline: 'declined' }
};
const returnToHindy: Conversation = {
	returnForest: { listenReturn: 'translationPrompt' },
	translationPrompt: { showTranslation: 'translationRead' },
	translationRead: { headOut: 'templeLead' },
	templeLead: { follow: 'temple' }
};
const hindyInCuzcus: Conversation = {
	ruins: { askWhereRuins: 'oldCapital' },
	oldCapital: { askNextRuins: 'searchRuins' },
	searchRuins: { enterRuins: 'cuzcusEntrance' }
};
const hindyAfterCuzcus: Conversation = {
	cuzcusTreasure: { tres: 'cuzcusEngraving' },
	cuzcusEngraving: { money: 'cuzcusRoyalFamilies' },
	cuzcusRoyalFamilies: { money2: 'cuzcusTabletValue' },
	cuzcusTabletValue: { maudit: 'cuzcusCurse' },
	cuzcusCurse: { search: 'cuzcusBorder' }
};
const meetingMayinca: Conversation = {
	university: { speak: 'greeting' },
	greeting: { repeat: 'introductions' },
	introductions: { respond: 'conversation' },
	conversation: { understand: 'question' },
	question: { requestTranslation: 'notes' },
	notes: { inscriptions: 'working' }
};
const settlement: Conversation = {
	translationReady: { ackTranslation: 'fee' },
	fee: { askFees: 'antiquities' },
	antiquities: { askAntiques: 'artifacts' }
};
const afterPayment: Conversation = {
	decoded: { continueResearch: 'mayincaDaughter' },
	mayincaDaughter: { askDaughter: 'oldTreasure' },
	oldTreasure: { askTreasure: 'treasureLegend' },
	treasureLegend: { listenLegend: 'curseLegend' },
	curseLegend: { askCurse: 'mayincaWarning' },
	mayincaWarning: { thankMayinca: 'mayincaFarewell' }
};

function nextPhase(conversation: Conversation, from: string, link: string): string {
	const links = Object.hasOwn(conversation, from) ? conversation[from] : undefined;
	if (!links || !Object.hasOwn(links, link)) unavailable();
	return links[link]!;
}

function unavailable(): never {
	throw new ExpectedError('dialogNotAvailable', { statusCode: 409 });
}

async function readResearch(tx: Prisma.TransactionClient, context: DialogContext) {
	if (
		!context.world.activeFeatures.has('monisl') ||
		!context.dinoz.statusIds.has(DinozStatusId.MONISL) ||
		context.dinoz.life <= 0 ||
		context.dinoz.placeId !== context.dialog.place
	)
		return null;
	const dinoz = await tx.dinoz.findFirst({
		where: { id: context.dinoz.id, userId: context.user.id, state: null, canRename: false, concentration: null },
		select: { id: true }
	});
	if (!dinoz) return null;
	try {
		const snapshot = await readMonislScenarioState(tx, context.user.id);
		if (snapshot.kind !== 'v2') return null;
		const stage = snapshot.progression;
		if (context.dialog.id === MONISL_HINDY_CUSCOUZ_DIALOG_ID) {
			if (stage !== 4 && stage !== 5) return null;
			const quetzaco = await tx.monislDungeonCompletion.findUnique({
				where: { userId_dungeonId: { userId: context.user.id, dungeonId: 'mquetz' } },
				select: { finalMapId: true }
			});
			return quetzaco?.finalMapId === 'mquetz_0' ? snapshot : null;
		}
		if (context.dialog.id === MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID) {
			if (stage !== 5) return null;
			const cuzcus = await tx.monislDungeonCompletion.findUnique({
				where: { userId_dungeonId: { userId: context.user.id, dungeonId: 'mcuzco' } },
				select: { finalMapId: true }
			});
			return cuzcus?.finalMapId === 'mcuzco_2' ? snapshot : null;
		}
		if (
			context.user.scenarios.get(MBEGIN_SCENARIO_KEY)?.progression !== MBEGIN_STAGE.COMPLETED ||
			!snapshot.state.account.hotpanConsumedAt ||
			snapshot.state.account.mgard1 !== true ||
			snapshot.state.account.mgard2 !== true ||
			!validateMbeginProgressionCoherence(MBEGIN_STAGE.COMPLETED, snapshot.state, context.now).valid
		)
			return null;
		const completed = await tx.monislDungeonCompletion.findUnique({
			where: { userId_dungeonId: { userId: context.user.id, dungeonId: 'mbegin' } },
			select: { finalMapId: true }
		});
		if (completed?.finalMapId !== 'mbegin_0') return null;
		const hindy = context.dialog.id === MONISL_HINDY_DIALOG_ID;
		if (hindy ? ![0, 1, 3, 4].includes(stage) : ![1, 2, 3].includes(stage)) return null;
		return snapshot;
	} catch (error) {
		if (error instanceof MonislScenarioStateError) return null;
		throw error;
	}
}

export async function canShowMonislResearch(tx: Prisma.TransactionClient, context: DialogContext): Promise<boolean> {
	const state = await readResearch(tx, context);
	return state !== null && canStartResearch(context, state);
}

function phase(
	dialog: RuntimeDialog,
	context: DialogContext,
	phaseId: string,
	choices: readonly string[] = [],
	remainingWaitMs?: number
): DialogPhaseResponse {
	return {
		dialogId: dialog.id,
		phaseId,
		name: dialog.name,
		text: translation + phaseId,
		fast: false,
		pnj: dialog.pnj,
		links: choices.map(id => ({
			id,
			text: translation + 'choice.' + id,
			confirm: Object.hasOwn(artifacts, id),
			sequenceProof: createMbeginOfferLinkProof(context, phaseId, id)
		})),
		...(remainingWaitMs === undefined
			? {}
			: { contextualObjective: { text: translation + 'waitObjective', remainingWaitMs } }),
		actions: {}
	};
}

type ResearchState = NonNullable<Awaited<ReturnType<typeof readResearch>>>;

function canStartResearch(context: DialogContext, state: ResearchState) {
	if (context.dialog.id === MONISL_HINDY_CUSCOUZ_DIALOG_ID) return state.progression === 4;
	if (context.dialog.id === MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID) return state.progression === 5;
	return state.progression < (context.dialog.id === MONISL_HINDY_DIALOG_ID ? 4 : 3);
}

function conversationPhase(dialog: RuntimeDialog, context: DialogContext, conversation: Conversation, id: string) {
	return phase(dialog, context, id, Object.hasOwn(conversation, id) ? Object.keys(conversation[id]!) : []);
}

function renderArtifacts(dialog: RuntimeDialog, context: DialogContext) {
	const available = artifactKeys.filter(key => (context.user.ingredients.get(artifacts[key].ingredientId) ?? 0) > 0);
	return phase(dialog, context, available.length ? 'artifacts' : 'noArtifacts', available);
}

function render(dialog: RuntimeDialog, context: DialogContext, state: ResearchState): DialogPhaseResponse {
	if (dialog.id === MONISL_HINDY_CUSCOUZ_DIALOG_ID) return conversationPhase(dialog, context, hindyInCuzcus, 'ruins');
	if (dialog.id === MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID)
		return conversationPhase(dialog, context, hindyAfterCuzcus, 'cuzcusTreasure');
	if (dialog.id === MONISL_HINDY_DIALOG_ID) {
		return state.progression === 3
			? conversationPhase(dialog, context, returnToHindy, 'returnForest')
			: conversationPhase(dialog, context, forest, 'forest');
	}
	if (state.progression === 1) return conversationPhase(dialog, context, meetingMayinca, 'university');
	const timer = getMonislTimerStatus(state, 'mayinca', context.now);
	if (!timer.started || timer.remainingMs === null) unavailable();
	if (!timer.satisfied) return phase(dialog, context, 'working', ['refresh'], timer.remainingMs);
	return conversationPhase(dialog, context, settlement, 'translationReady');
}

export async function interactWithMonislResearch(
	tx: Prisma.TransactionClient,
	dialog: RuntimeDialog,
	params: {
		userId: string;
		dinozId: number;
		now?: Date;
		phaseId?: string;
		linkId?: string;
		sequenceProof?: string;
	}
): Promise<DialogPhaseResponse> {
	const context = await buildDialogContext(tx, { ...params, dialog });
	const current = await readResearch(tx, context);
	if (!current) unavailable();
	const { progression } = current;
	const { phaseId, linkId, sequenceProof, userId } = params;
	if (linkId === undefined) {
		if (!canStartResearch(context, current)) unavailable();
		return render(dialog, context, current);
	}
	if (phaseId === undefined || sequenceProof === undefined) unavailable();
	const expiresAt = assertMbeginOfferLinkProof(context, phaseId, linkId, sequenceProof);
	const advance = async (
		expectedStage: number,
		targetStage: number,
		operationId: string,
		parameters: Prisma.JsonObject = {}
	) => {
		const result = await transitionMonislScenarioTx(tx, userId, {
			expectedStage,
			targetStage,
			operationId,
			parameters
		});
		if (result.kind === 'conflict') unavailable();
		return result.kind;
	};

	if (dialog.id === MONISL_HINDY_CUSCOUZ_DIALOG_ID) {
		const next = nextPhase(hindyInCuzcus, phaseId, linkId);
		if (next === 'cuzcusEntrance') await advance(4, 5, 'j9-hindy-cuzcus');
		else if (progression !== 4) unavailable();
		return conversationPhase(dialog, context, hindyInCuzcus, next);
	}
	if (dialog.id === MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID)
		return conversationPhase(dialog, context, hindyAfterCuzcus, nextPhase(hindyAfterCuzcus, phaseId, linkId));
	if (dialog.id === MONISL_HINDY_DIALOG_ID) {
		if (progression <= 1) {
			const next = nextPhase(forest, phaseId, linkId);
			if (next === 'mayincaRoute') await advance(0, 1, 'j8-hindy-partnership');
			if (progression === 1 && next === 'cuz') return phase(dialog, context, 'cuz');
			if (progression === 1 && next === 'treasure') unavailable();
			return conversationPhase(dialog, context, forest, next);
		}
		const next = nextPhase(returnToHindy, phaseId, linkId);
		if (next === 'temple') await advance(3, 4, 'j8-hindy-quetzaco');
		else if (progression !== 3) unavailable();
		return conversationPhase(dialog, context, returnToHindy, next);
	}
	if (phaseId === 'notes' && linkId === 'inscriptions' && (progression === 1 || progression === 2)) {
		const started = await startMonislCampaignTimerTx(
			tx,
			userId,
			'mayinca',
			{
				expectedStage: 1,
				targetStage: 2,
				operationId: 'j8-mayinca-inscriptions'
			},
			context.now
		);
		if (started.kind === 'conflict') unavailable();
		const updated = await readResearch(tx, context);
		if (!updated) unavailable();
		return render(dialog, context, updated);
	}
	if (progression === 1)
		return conversationPhase(dialog, context, meetingMayinca, nextPhase(meetingMayinca, phaseId, linkId));
	if (phaseId === 'working' && linkId === 'refresh' && progression === 2) return render(dialog, context, current);
	if (phaseId !== 'artifacts' && progression === 3)
		return conversationPhase(dialog, context, afterPayment, nextPhase(afterPayment, phaseId, linkId));
	if (phaseId !== 'artifacts' && progression === 2) {
		if (!getMonislTimerStatus(current, 'mayinca', context.now).satisfied) unavailable();
		const next = nextPhase(settlement, phaseId, linkId);
		return next === 'artifacts'
			? renderArtifacts(dialog, context)
			: conversationPhase(dialog, context, settlement, next);
	}
	if (phaseId !== 'artifacts' || !Object.hasOwn(artifacts, linkId) || progression < 2) unavailable();
	const { ingredientId, advances } = artifacts[linkId as Artifact];
	if (!getMonislTimerStatus(current, 'mayinca', context.now).satisfied) unavailable();
	if (!advances && progression !== 2) unavailable();
	const proofHash = createHash('sha256').update(sequenceProof).digest('hex');
	const rejected = current.state.mayinca?.rejectedDeliveries ?? [];
	if (!advances && rejected.some(receipt => receipt.proofHash === proofHash))
		return phase(dialog, context, 'rejectedArtifact');
	const shouldConsume = !advances || (await advance(2, 3, 'j8-mayinca-artifact', { ingredientId })) === 'applied';
	if (shouldConsume) {
		const consumed = await tx.userIngredients.updateMany({
			where: { userId, ingredientId, quantity: { gte: 1 } },
			data: { quantity: { decrement: 1 } }
		});
		if (consumed.count !== 1) throw new ExpectedError('notEnoughIngredients', { statusCode: 409 });
	}
	if (advances) return conversationPhase(dialog, context, afterPayment, 'decoded');
	await patchMonislScenarioStateTx(
		tx,
		userId,
		{
			mayinca: {
				rejectedDeliveries: [
					...rejected.filter(receipt => Date.parse(receipt.expiresAt) > context.now.getTime()),
					{ proofHash, expiresAt: new Date(expiresAt).toISOString() }
				]
			}
		},
		{ preserveUpdatedAt: true }
	);
	return phase(dialog, context, 'rejectedArtifact');
}
