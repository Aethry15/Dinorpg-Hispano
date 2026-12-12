import {
	isMonislPeaceDialog,
	peaceConversations,
	peaceInterventions
} from '@dinorpg/core/models/dialogs/data/monislPeace.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import type { RuntimeDialog } from '@dinorpg/core/models/dialogs/dialogRuntime.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { Ingredient } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import { addStatusToDinoz } from '../../Dinoz/Controller/dinozStatus.controller.js';
import {
	MonislScenarioStateError,
	patchMonislScenarioStateTx,
	readMonislScenarioState,
	transitionMonislScenarioTx
} from '../../Scenario/Service/monislScenarioState.service.js';
import { recordMonislTrainingMilestoneTx } from '../../Scenario/Service/monislTrainingMilestone.service.js';
import { buildDialogContext, type DialogContext } from '../Controller/dialog.context.js';
import { assertMbeginOfferLinkProof, createMbeginOfferLinkProof } from './mbeginOfferProof.js';

const seed = Ingredient.GRAINE_DE_DEVOREUSE;
const curse = DinozStatusId.CUSCOUZ_MALEDICTION;

const linearScenes = {
	monisl_antraxov_seed: ['begin', 'ask', 'explain', 'euh', 'how', 'what', 'whatfor', 'where', 'ok', 'give'],
	monisl_antraxov_truce: ['begin', 'thx'],
	monisl_grotox_truce: ['begin', 'thx'],
	monisl_peace_meeting: ['begin', ...peaceInterventions, 'confirm'],
	monisl_antraxov_training: ['begin', 'ok', 'why', 'go'],
	monisl_antraxov_glove: ['begin', 'sorry', 'sorry2', 'gant']
} as const;
const pepperIntro = ['begin', 'go', 'hi', 'euh', 'yes', 'yes2', 'ok', 'yes3'];

function unavailable(): never {
	throw new ExpectedError('dialogNotAvailable', { statusCode: 409 });
}

async function readPeaceDialog(tx: Prisma.TransactionClient, context: DialogContext) {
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
		return state.kind === 'v2' ? state : null;
	} catch (error) {
		if (error instanceof MonislScenarioStateError) return null;
		throw error;
	}
}

function canOpen(id: keyof typeof peaceConversations, stage: number, context: DialogContext) {
	if (id === 'monisl_pepper') return true;
	if (id === 'monisl_antraxov_glove') return stage === 17 && context.dinoz.completedMissionKeys.has('mcapt4');
	if (id === 'monisl_grotox_pmi') return stage >= 16;
	if (id === 'monisl_antraxov_cure')
		return stage === 18 || (stage === 17 && !context.dinoz.completedMissionKeys.has('mcapt4'));
	return stage === peaceConversations[id].stage;
}

export async function canShowMonislPeaceDialog(tx: Prisma.TransactionClient, context: DialogContext) {
	const id = context.dialog.id;
	if (!isMonislPeaceDialog(id)) return false;
	const state = await readPeaceDialog(tx, context);
	return !!state && canOpen(id, state.progression, context);
}

function phase(
	dialog: RuntimeDialog,
	context: DialogContext,
	id: string,
	choices: ReadonlyArray<string> = [],
	collectedPMI = false
): DialogPhaseResponse {
	const root = 'npc.monislPeace.' + dialog.id;
	const speaker = id.startsWith('end_antrax')
		? 'antraxov'
		: id.startsWith('end_grotox')
			? 'grotox'
			: id === 'end_come'
				? 'hindy'
				: undefined;
	return {
		dialogId: dialog.id,
		phaseId: id,
		name: speaker && speaker !== 'hindy' ? 'npc.monislPeace.name.' + speaker : dialog.name,
		text: root + '.' + id,
		pnj: speaker && speaker !== 'hindy' ? { ...dialog.pnj, gfx: speaker } : dialog.pnj,
		fast: false,
		...(speaker ? { peaceScene: { speaker } } : {}),
		links: choices.map(link => ({
			id: link,
			text: root + '.choice.' + (link.startsWith('yes:') ? 'yes' : link),
			confirm: false,
			sequenceProof: createMbeginOfferLinkProof(context, id, link)
		})),
		actions: collectedPMI ? { collectedRewardId: Reward.PMI } : {}
	};
}

async function recordMainStoryCompletion(tx: Prisma.TransactionClient, userId: string, now: Date) {
	const state = await readMonislScenarioState(tx, userId);
	if (state.kind !== 'v2' || state.progression < 17 || state.state.milestones.mainStoryCompletedAt) return;
	const pmi = await tx.userRewards.findUnique({
		where: { rewardId_userId: { userId, rewardId: Reward.PMI } },
		select: { id: true }
	});
	if (pmi) {
		await patchMonislScenarioStateTx(
			tx,
			userId,
			{ milestones: { mainStoryCompletedAt: now.toISOString() } },
			{ preserveUpdatedAt: true }
		);
		await recordMonislTrainingMilestoneTx(tx, userId, now);
	}
}

async function pepperDialog(
	tx: Prisma.TransactionClient,
	dialog: RuntimeDialog,
	context: DialogContext,
	phaseId?: string,
	linkId?: string
) {
	const { dinoz } = context;
	const introduced = dinoz.statusIds.has(DinozStatusId.PEPPER_INTRODUCED) || dinoz.completedMissionKeys.has('mcapt1');
	const trained = dinoz.completedMissionKeys.has('mcapt5');
	if (linkId === undefined) {
		if (trained) return phase(dialog, context, 'gloveBegin');
		return introduced ? phase(dialog, context, 'missionsBegin', ['missions']) : phase(dialog, context, 'begin', ['go']);
	}
	if (!trained && introduced && phaseId === 'missionsBegin' && linkId === 'missions') {
		return { ...phase(dialog, context, 'missions'), actions: { missionsGroup: 'capture' } };
	}
	const index = pepperIntro.indexOf(linkId);
	if (index <= 0 || pepperIntro[index - 1] !== phaseId || trained || (introduced && linkId !== 'yes3')) unavailable();
	if (linkId === 'yes3') {
		if (!introduced) await addStatusToDinoz(dinoz.id, DinozStatusId.PEPPER_INTRODUCED, tx);
		return phase(dialog, context, 'yes3', ['missions']);
	}
	return phase(dialog, context, linkId, [pepperIntro[index + 1]!]);
}

async function cureDialog(
	tx: Prisma.TransactionClient,
	dialog: RuntimeDialog,
	context: DialogContext,
	phaseId?: string,
	linkId?: string
) {
	const cursed = context.dinoz.statusIds.has(curse);
	if (linkId === undefined) return phase(dialog, context, 'begin', [cursed ? 'heal2' : 'heal1']);
	if (phaseId === 'begin' && linkId === 'heal1' && !cursed) return phase(dialog, context, 'heal1');
	if (phaseId === 'begin' && linkId === 'heal2' && cursed) {
		const status = await tx.dinozStatus.findUniqueOrThrow({
			where: { statusId_dinozId: { dinozId: context.dinoz.id, statusId: curse } },
			select: { id: true }
		});
		return phase(dialog, context, 'heal2', ['yes:' + status.id, 'no']);
	}
	if (phaseId === 'heal2' && linkId === 'no') return phase(dialog, context, 'no');
	if (phaseId !== 'heal2' || !/^yes:[1-9]\d*$/.test(linkId)) unavailable();
	// The signed link authorizes deletion of this specific application, even if another is granted later.
	const removed = await tx.dinozStatus.deleteMany({
		where: {
			id: Number(linkId.slice(4)),
			dinozId: context.dinoz.id,
			statusId: curse,
			dinoz: { userId: context.user.id }
		}
	});
	if (!removed.count && cursed) unavailable();
	return phase(dialog, context, 'yes');
}

export async function interactWithMonislPeaceDialog(
	tx: Prisma.TransactionClient,
	dialog: RuntimeDialog,
	params: { userId: string; dinozId: number; now?: Date; phaseId?: string; linkId?: string; sequenceProof?: string }
) {
	const id = dialog.id;
	if (!isMonislPeaceDialog(id)) unavailable();
	const context = await buildDialogContext(tx, { ...params, dialog });
	const state = await readPeaceDialog(tx, context);
	if (!state) unavailable();
	const { userId, phaseId, linkId, sequenceProof } = params;
	const open = canOpen(id, state.progression, context);
	if (linkId === undefined && !open) unavailable();
	if (linkId !== undefined) {
		if (!phaseId || !sequenceProof) unavailable();
		assertMbeginOfferLinkProof(context, phaseId, linkId, sequenceProof);
	}
	if (id === 'monisl_pepper') {
		if (
			phaseId === 'yes3' &&
			linkId === 'missions' &&
			context.dinoz.statusIds.has(DinozStatusId.PEPPER_INTRODUCED) &&
			!context.dinoz.completedMissionKeys.has('mcapt5')
		) {
			return { ...phase(dialog, context, 'missions'), actions: { missionsGroup: 'capture' } };
		}
		return pepperDialog(tx, dialog, context, phaseId, linkId);
	}
	if (id === 'monisl_antraxov_glove' && !context.dinoz.completedMissionKeys.has('mcapt4')) unavailable();

	if (id === 'monisl_antraxov_cure') {
		if (!open) unavailable();
		return cureDialog(tx, dialog, context, phaseId, linkId);
	}
	if (id === 'monisl_grotox_pmi') {
		if (!open) unavailable();
		const hasPMI = context.user.collections.has('pmi');
		if (linkId === undefined)
			return hasPMI ? phase(dialog, context, 'thanks') : phase(dialog, context, 'begin', ['obj']);
		if (phaseId === 'begin' && linkId === 'obj' && !hasPMI) return phase(dialog, context, 'obj', ['take']);
		if (phaseId !== 'obj' || linkId !== 'take') unavailable();
		if (!hasPMI) {
			await tx.userRewards.createMany({ data: { userId, rewardId: Reward.PMI }, skipDuplicates: true });
			await recordMainStoryCompletion(tx, userId, context.now);
		}
		return phase(dialog, context, 'take', [], true);
	}

	const phases: readonly string[] = linearScenes[id];
	const render = (index: number) => {
		const current = phases[index]!;
		const next = phases[index + 1];
		const link = next === peaceInterventions[0] ? 'watch' : next;
		return phase(dialog, context, current, link ? [link] : []);
	};
	if (linkId === undefined) return render(0);
	const nextPhase = linkId === 'watch' ? peaceInterventions[0] : linkId;
	const index = phases.indexOf(nextPhase);
	if (index <= 0 || phases[index - 1] !== phaseId) unavailable();
	if (index !== phases.length - 1) {
		if (!open) unavailable();
		return render(index);
	}

	const from = peaceConversations[id].stage;
	const seedDelivery = id === 'monisl_antraxov_seed';
	if (seedDelivery && open && (context.user.ingredients.get(seed) ?? 0) < 1)
		return phase(dialog, context, 'missingSeed');
	const result = await transitionMonislScenarioTx(tx, userId, {
		expectedStage: from,
		targetStage: from + 1,
		operationId: 'j12-' + id,
		...(seedDelivery ? { parameters: { ingredientId: seed } } : {})
	});
	if (result.kind === 'conflict') unavailable();
	if (result.kind === 'applied') {
		if (seedDelivery) {
			const consumed = await tx.userIngredients.updateMany({
				where: { userId, ingredientId: seed, quantity: { gte: 1 } },
				data: { quantity: { decrement: 1 } }
			});
			if (consumed.count !== 1) throw new ExpectedError('notEnoughIngredients', { statusCode: 409 });
		}
		if (id === 'monisl_antraxov_training') await recordMainStoryCompletion(tx, userId, context.now);
	}
	return render(index);
}
