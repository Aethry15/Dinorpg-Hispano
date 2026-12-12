import { JOVEBOZE_ISLAND_DIALOG_ID } from '@dinorpg/core/models/dialogs/data/joveboze.dialog.js';
import { isMbeginJourneyDialog } from '@dinorpg/core/models/dialogs/data/mbeginJourney.dialog.js';
import { MBEGIN_OFFER_DIALOG_ID } from '@dinorpg/core/models/dialogs/data/mbeginOffer.dialog.js';
import { isMonislGuardDialog, MONISL_VEGETOX_GUARD } from '@dinorpg/core/models/dialogs/data/monislGuards.dialog.js';
import { isMonislPeaceDialog } from '@dinorpg/core/models/dialogs/data/monislPeace.dialog.js';
import { isMonislResearchDialog } from '@dinorpg/core/models/dialogs/data/monislResearch.dialog.js';
import { isMonislWarDialog } from '@dinorpg/core/models/dialogs/data/monislWar.dialog.js';
import { DialogPhaseResponse, DialogResponseLink } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { RuntimeDialog, RuntimeDialogLink, RuntimeDialogPhase } from '@dinorpg/core/models/dialogs/dialogRuntime.js';
import { dinozStatusIdByKey } from '@dinorpg/core/models/dinoz/statusKeyMap.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { DinozState, Prisma } from '../../../../prisma/index.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { advanceDinozMissionOnTalk } from '../../Mission/Controller/mission.progress.js';
import { prisma } from '../../prisma.js';
import { applyMbeginActionTx, canOfferMbeginTx } from '../../Scenario/Service/mbeginProgress.service.js';
import { checkDialogCondition } from '../../utils/conditions/checkDialogCondition.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { buildDialogContext, getScenarioProgress } from '../Controller/dialog.context.js';
import { applyDialogPhaseEffects } from '../Controller/dialog.effects.js';
import { getDialogById, getDialogs } from '../Controller/dialog.registry.js';
import {
	findDialogFightPhaseByReturnPhase,
	getDialogFightLockStatusKey
} from '../Controller/dialogReturnPhase.controller.js';
import { canShowMbeginJourney, interactWithMbeginJourney } from './mbeginJourneyDialog.service.js';
import { assertMbeginOfferLinkProof, createMbeginOfferLinkProof } from './mbeginOfferProof.js';
import {
	assertVegetoxLinkProof,
	canUseMonislGuard,
	createVegetoxLinkProof,
	grantMonislGuardFlag
} from './monislGuards.service.js';
import { canShowMonislPeaceDialog, interactWithMonislPeaceDialog } from './monislPeaceDialog.service.js';
import { canShowMonislResearch, interactWithMonislResearch } from './monislResearchDialog.service.js';
import { canShowMonislWarDialog, interactWithMonislWarDialog } from './monislWarDialog.service.js';

type DialogTransaction = Prisma.TransactionClient;

type OpenDialogParams = {
	userId: string;
	dinozId: number;
	dialogId: string;
	now?: Date;
};

type SelectDialogLinkParams = {
	userId: string;
	dinozId: number;
	dialogId: string;
	phaseId: string;
	linkId: string;
	sequenceProof?: string;
	now?: Date;
};

export type AvailableDialogSummary = {
	id: string;
	name: string;
	place: RuntimeDialog['place'];
	pnj: RuntimeDialog['pnj'];
	resumePhaseId?: string;
};

type EnterDialogPhaseOptions = {
	applySpecials?: boolean;
	applyEffects?: boolean;
	advanceTalkMission?: boolean;
	now?: Date;
};

export function getDialogPhase(dialog: RuntimeDialog, phaseId: string): RuntimeDialogPhase {
	const phase = dialog.phases[phaseId];
	if (!phase) {
		throw new Error(`Unknown phase "${phaseId}" in dialog "${dialog.id}"`);
	}
	return phase;
}

function getDialogLink(dialog: RuntimeDialog, linkId: string): RuntimeDialogLink {
	const link = dialog.links[linkId];
	if (!link) {
		throw new Error(`Unknown link "${linkId}" in dialog "${dialog.id}"`);
	}
	return link;
}

function ensurePhaseContainsLink(phase: RuntimeDialogPhase, linkId: string, dialogId: string) {
	if (!phase.next.includes(linkId)) {
		throw new Error(`Link "${linkId}" is not available from phase "${phase.id}" in dialog "${dialogId}"`);
	}
}

function resolveVisibleLinks(
	dialog: RuntimeDialog,
	phase: RuntimeDialogPhase,
	context: Awaited<ReturnType<typeof buildDialogContext>>
): DialogResponseLink[] {
	const visibleLinks: DialogResponseLink[] = [];
	for (const linkId of phase.next) {
		const link = getDialogLink(dialog, linkId);
		if (link.cond && !checkDialogCondition(link.cond, context)) {
			continue;
		}
		//console.log('COND RAW', link.id, JSON.stringify(link.cond, null, 2));
		visibleLinks.push({
			id: link.id,
			text: link.text,
			confirm: link.confirm,
			...(dialog.id === MONISL_VEGETOX_GUARD && { sequenceProof: createVegetoxLinkProof(context, phase.id, link.id) }),
			...(dialog.id === MBEGIN_OFFER_DIALOG_ID && {
				sequenceProof: createMbeginOfferLinkProof(context, phase.id, link.id)
			})
		});
	}
	return visibleLinks;
}

async function lockDialogInteraction(
	tx: DialogTransaction,
	userId: string,
	dinozId: number,
	dialogId: string
): Promise<void> {
	// Only startDialog/selectDialogLink call this. Listing and resuming read-only phases stay available.
	await lockUserGameplayTransaction(tx, userId);
	await assertNoActiveMtDungeon(userId, [dinozId], tx);
	const lockKey = `${userId}:${dinozId}:${dialogId}`;
	await tx.$executeRaw`
		SELECT pg_advisory_xact_lock(
			hashtextextended(${lockKey}, 0::bigint)
		)
	`;
}

export async function enterDialogPhase(
	tx: DialogTransaction,
	dialog: RuntimeDialog,
	phase: RuntimeDialogPhase,
	userId: string,
	dinozId: number,
	options: EnterDialogPhaseOptions = {}
): Promise<DialogPhaseResponse> {
	const beforeContext = await buildDialogContext(tx, {
		userId,
		dinozId,
		dialog,
		now: options.now
	});
	const phaseResult = await applyDialogPhaseEffects(tx, {
		context: beforeContext,
		dialog,
		phase,
		applySpecials: options.applySpecials,
		applyEffects: options.applyEffects
	});
	const isGuard = isMonislGuardDialog(dialog.id);
	if (isGuard && options.applyEffects !== false) {
		await grantMonislGuardFlag(tx, beforeContext, phase.id);
	}
	if (
		options.advanceTalkMission !== false &&
		dialog.id !== JOVEBOZE_ISLAND_DIALOG_ID &&
		dialog.id !== MBEGIN_OFFER_DIALOG_ID &&
		!isGuard
	) {
		await advanceDinozMissionOnTalk(tx, {
			dinozId,
			npcKey: dialog.id
		});
	}
	const afterContext = await buildDialogContext(tx, {
		userId,
		dinozId,
		dialog,
		now: options.now
	});
	const links = resolveVisibleLinks(dialog, phase, afterContext);
	return {
		dialogId: dialog.id,
		phaseId: phase.id,
		name: phase.name,
		text: phase.text,
		fast: phase.fast,
		pnj: phaseResult.pnj,
		links,
		actions: phaseResult.actions
	};
}

export async function assertDialogAvailability(
	tx: DialogTransaction,
	dialog: RuntimeDialog,
	userId: string,
	dinozId: number,
	now?: Date
) {
	const dinoz = await tx.dinoz.findUnique({ where: { id: dinozId }, select: { state: true } });
	if (dinoz?.state === DinozState.clinic) {
		throw new ExpectedError('clinic.treatmentInProgress', { statusCode: 409 });
	}
	if (dialog.inject.length > 0) {
		throw new ExpectedError('dialogNotAvailable');
	}
	const context = await buildDialogContext(tx, {
		userId,
		dinozId,
		dialog,
		now
	});
	if (
		(dialog.cond && !checkDialogCondition(dialog.cond, context)) ||
		(isMonislGuardDialog(dialog.id) && !(await canUseMonislGuard(tx, context))) ||
		(dialog.id === MBEGIN_OFFER_DIALOG_ID && !(await canOfferMbeginTx(tx, userId, dinozId, context.now)))
	) {
		throw new ExpectedError('dialogNotAvailable');
	}
}

function withDialogContext(
	context: Awaited<ReturnType<typeof buildDialogContext>>,
	dialog: RuntimeDialog
): Awaited<ReturnType<typeof buildDialogContext>> {
	return {
		...context,
		dialog: {
			id: dialog.id,
			place: dialog.place
		}
	};
}

export async function listAvailableDialogs(params: {
	userId: string;
	dinozId: number;
	now?: Date;
}): Promise<AvailableDialogSummary[]> {
	return prisma.$transaction(async tx => {
		const availableDialogs: AvailableDialogSummary[] = [];
		const dialogs = getDialogs();
		if (dialogs.length === 0) {
			return availableDialogs;
		}
		const baseContext = await buildDialogContext(tx, {
			userId: params.userId,
			dinozId: params.dinozId,
			dialog: {
				id: dialogs[0].id,
				place: dialogs[0].place
			},
			now: params.now
		});
		for (const dialog of dialogs) {
			if (dialog.inject.length > 0) continue;
			if (baseContext.dinoz.placeId !== dialog.place) {
				continue;
			}
			const context = withDialogContext(baseContext, dialog);
			const isNormallyAvailable =
				(!dialog.cond || checkDialogCondition(dialog.cond, context)) &&
				(!isMonislGuardDialog(dialog.id) || (await canUseMonislGuard(tx, context))) &&
				(!isMbeginJourneyDialog(dialog.id) || (await canShowMbeginJourney(tx, dialog, context))) &&
				(!isMonislResearchDialog(dialog.id) || (await canShowMonislResearch(tx, context))) &&
				(!isMonislWarDialog(dialog.id) || (await canShowMonislWarDialog(tx, context))) &&
				(!isMonislPeaceDialog(dialog.id) || (await canShowMonislPeaceDialog(tx, context))) &&
				(dialog.id !== MBEGIN_OFFER_DIALOG_ID ||
					(await canOfferMbeginTx(tx, params.userId, params.dinozId, context.now)));
			if (isNormallyAvailable) {
				availableDialogs.push({
					id: dialog.id,
					name: dialog.name,
					place: dialog.place,
					pnj: dialog.pnj
				});
				continue;
			}
			/*
			 * Le cond global peut avoir volontairement été
			 * invalidé par la victoire du combat.
			 * Exemple Taurus :
			 * scenario(intro, 5)
			 *       ↓ victoire
			 * scenario(intro, 6)
			 * Dans ce cas on permet uniquement la reprise
			 * de la continuation post-combat.
			 */
			const resumePhase = findAvailablePostFightResumePhase(dialog, context);
			if (!resumePhase) {
				continue;
			}
			availableDialogs.push({
				id: dialog.id,
				name: dialog.name,
				place: dialog.place,
				pnj: dialog.pnj,
				resumePhaseId: resumePhase.id
			});
		}
		return availableDialogs;
	});
}

export async function startDialog(params: OpenDialogParams): Promise<DialogPhaseResponse> {
	return prisma.$transaction(async tx => {
		const dialog = getDialogById(params.dialogId);
		await lockDialogInteraction(tx, params.userId, params.dinozId, dialog.id);
		if (isMbeginJourneyDialog(dialog.id)) return interactWithMbeginJourney(tx, dialog, params);
		if (isMonislResearchDialog(dialog.id)) return interactWithMonislResearch(tx, dialog, params);
		if (isMonislWarDialog(dialog.id)) return interactWithMonislWarDialog(tx, dialog, params);
		if (isMonislPeaceDialog(dialog.id)) return interactWithMonislPeaceDialog(tx, dialog, params);
		await assertDialogAvailability(tx, dialog, params.userId, params.dinozId, params.now);
		const phase = getDialogPhase(dialog, dialog.first);
		return enterDialogPhase(tx, dialog, phase, params.userId, params.dinozId, { now: params.now });
	});
}

export async function selectDialogLink(params: SelectDialogLinkParams): Promise<DialogPhaseResponse> {
	return prisma.$transaction(async tx => {
		const dialog = getDialogById(params.dialogId);
		await lockDialogInteraction(tx, params.userId, params.dinozId, dialog.id);
		if (isMbeginJourneyDialog(dialog.id)) return interactWithMbeginJourney(tx, dialog, params);
		if (isMonislResearchDialog(dialog.id)) return interactWithMonislResearch(tx, dialog, params);
		if (isMonislWarDialog(dialog.id)) return interactWithMonislWarDialog(tx, dialog, params);
		if (isMonislPeaceDialog(dialog.id)) return interactWithMonislPeaceDialog(tx, dialog, params);
		if (
			(isMonislGuardDialog(dialog.id) || dialog.id === MBEGIN_OFFER_DIALOG_ID) &&
			!dialog.phases[params.phaseId]?.next?.includes(params.linkId)
		) {
			throw new ExpectedError('dialogNotAvailable');
		}
		const currentPhase = getDialogPhase(dialog, params.phaseId);
		const currentContext = await buildDialogContext(tx, {
			userId: params.userId,
			dinozId: params.dinozId,
			dialog,
			now: params.now
		});
		const postFightState = getPostFightContinuationState(dialog, currentPhase, currentContext);
		if (postFightState === false) {
			throw new ExpectedError(`Dialog fight continuation "${dialog.id}:${currentPhase.id}" has not been completed`);
		}
		/*
		 * true :
		 * on possède une preuve serveur qu'un combat précédent
		 * a été remporté et que cette phase appartient à sa
		 * continuation.
		 *
		 * Le cond global du dialogue peut avoir été invalidé
		 * volontairement par fight_win.
		 */
		if (postFightState !== true) {
			await assertDialogAvailability(tx, dialog, params.userId, params.dinozId, params.now);
		}
		const selectedLink = getDialogLink(dialog, params.linkId);
		ensurePhaseContainsLink(currentPhase, selectedLink.id, dialog.id);
		if (selectedLink.cond && !checkDialogCondition(selectedLink.cond, currentContext)) {
			throw new Error(`Link "${selectedLink.id}" is not currently available in dialog "${dialog.id}"`);
		}
		if (dialog.id === MONISL_VEGETOX_GUARD) {
			assertVegetoxLinkProof(currentContext, currentPhase.id, selectedLink.id, params.sequenceProof);
		}
		if (dialog.id === MBEGIN_OFFER_DIALOG_ID) {
			assertMbeginOfferLinkProof(currentContext, currentPhase.id, selectedLink.id, params.sequenceProof);
			if (currentPhase.id === 'mission' && selectedLink.id === 'accept') {
				const result = await applyMbeginActionTx(tx, params.userId, params.dinozId, 'start', currentContext.now);
				if (result.kind !== 'applied') throw new ExpectedError('dialogNotAvailable');
			}
		}
		const targetPhase = getDialogPhase(dialog, selectedLink.target);
		return enterDialogPhase(tx, dialog, targetPhase, params.userId, params.dinozId, { now: params.now });
	});
}

function isPhaseReachableFrom(dialog: RuntimeDialog, fromPhaseId: string, targetPhaseId: string): boolean {
	if (fromPhaseId === targetPhaseId) {
		return true;
	}
	const visited = new Set<string>();
	const pending: string[] = [fromPhaseId];
	while (pending.length > 0) {
		const phaseId = pending.shift();
		if (!phaseId || visited.has(phaseId)) {
			continue;
		}
		visited.add(phaseId);
		const phase = dialog.phases[phaseId];
		if (!phase) {
			continue;
		}
		for (const linkId of phase.next) {
			const link = dialog.links[linkId];
			if (!link) {
				continue;
			}
			if (link.target === targetPhaseId) {
				return true;
			}
			if (!visited.has(link.target)) {
				pending.push(link.target);
			}
		}
	}
	return false;
}

function doesPostFightContinuationLeaveDialogPlace(dialog: RuntimeDialog, returnPhase: RuntimeDialogPhase): boolean {
	const visited = new Set<string>();
	const pending = [returnPhase.id];
	const terminalPhases: RuntimeDialogPhase[] = [];
	while (pending.length > 0) {
		const phaseId = pending.shift();
		if (!phaseId || visited.has(phaseId)) {
			continue;
		}
		visited.add(phaseId);
		const phase = dialog.phases[phaseId];
		if (!phase) {
			continue;
		}
		if (phase.next.length === 0) {
			terminalPhases.push(phase);
			continue;
		}
		for (const linkId of phase.next) {
			const link = dialog.links[linkId];
			if (!link || visited.has(link.target)) {
				continue;
			}
			pending.push(link.target);
		}
	}
	if (terminalPhases.length === 0) {
		return false;
	}
	return terminalPhases.every(phase =>
		phase.effects.some(
			effect =>
				effect.type === 'moveRandom' && effect.places.length > 0 && effect.places.every(place => place !== dialog.place)
		)
	);
}

/**
 * Détermine si une phase fait partie d'une continuation
 * après un combat déjà remporté.
 *
 * Exemple :
 *
 * fight
 *   ↓
 * fight_win
 *   ↓
 * papy
 *   ↓
 * papy2
 *
 * fight_win, papy et papy2 sont tous considérés comme
 * faisant partie de la même continuation post-combat.
 */
function getPostFightContinuationState(
	dialog: RuntimeDialog,
	currentPhase: RuntimeDialogPhase,
	context: Awaited<ReturnType<typeof buildDialogContext>>
): boolean | null {
	let hasFailedCompletionProof = false;
	for (const returnPhase of Object.values(dialog.phases)) {
		/*
		 * Ce n'est une vraie phase de retour que si elle
		 * correspond à une phase contenant un combat.
		 */
		const fightPhase = findDialogFightPhaseByReturnPhase(dialog, returnPhase.id);
		if (!fightPhase) {
			continue;
		}
		/*
		 * La phase courante doit être le fight_win lui-même
		 * ou une phase accessible depuis celui-ci.
		 */
		if (!isPhaseReachableFrom(dialog, returnPhase.id, currentPhase.id)) {
			continue;
		}
		const completionState = getFightReturnCompletionState(dialog, returnPhase, context);
		if (completionState === true) {
			return true;
		}
		if (completionState === false) {
			hasFailedCompletionProof = true;
		}
	}
	/*
	 * false :
	 * la phase appartient bien à une branche post-combat,
	 * mais la victoire n'est pas prouvée.
	 * null :
	 * cette phase n'est pas une continuation post-combat
	 * vérifiable ; on utilisera le contrôle normal du dialogue.
	 */
	return hasFailedCompletionProof ? false : null;
}

function getFightReturnCompletionState(
	dialog: RuntimeDialog,
	returnPhase: RuntimeDialogPhase,
	context: Awaited<ReturnType<typeof buildDialogContext>>
): boolean | null {
	const fightPhase = findDialogFightPhaseByReturnPhase(dialog, returnPhase.id);
	if (!fightPhase) {
		return null;
	}
	let hasCompletionProof = false;
	/*
	 * Preuve historique via statut.
	 */
	const statusKey = getDialogFightLockStatusKey(fightPhase, returnPhase);
	if (statusKey) {
		hasCompletionProof = true;
		const statusId = dinozStatusIdByKey[statusKey];
		if (statusId == null) {
			return false;
		}
		if (!context.dinoz.statusIds.has(statusId)) {
			return false;
		}
	}
	/*
	 * Nouvelle preuve :
	 *
	 * une progression scénario placée dans fight_win
	 * n'est appliquée que par processDialogFight()
	 * après une victoire.
	 */
	for (const effect of returnPhase.effects) {
		if (effect.type === 'scenario') {
			hasCompletionProof = true;
			if (getScenarioProgress(context, effect.scenario) !== effect.phase) {
				return false;
			}
		} else if (effect.type === 'collection') {
			hasCompletionProof = true;
			if (!context.user.collections.has(effect.collection)) {
				return false;
			}
		}
	}
	return hasCompletionProof ? true : null;
}

function findAvailablePostFightResumePhase(
	dialog: RuntimeDialog,
	context: Awaited<ReturnType<typeof buildDialogContext>>
): RuntimeDialogPhase | undefined {
	for (const returnPhase of Object.values(dialog.phases)) {
		const fightPhase = findDialogFightPhaseByReturnPhase(dialog, returnPhase.id);
		if (!fightPhase) {
			continue;
		}
		/*
		 * Il faut une preuve serveur que le combat
		 * a réellement été remporté.
		 */
		if (getFightReturnCompletionState(dialog, returnPhase, context) !== true) {
			continue;
		}
		/*
		 * On n'expose automatiquement une reprise
		 * que lorsque terminer cette continuation
		 * fait quitter le lieu du dialogue.
		 * Cela empêche un dialogue terminé de rester
		 * disponible indéfiniment.
		 */
		if (!doesPostFightContinuationLeaveDialogPlace(dialog, returnPhase)) {
			continue;
		}
		return returnPhase;
	}
	return undefined;
}

export async function resumeDialogPhase(params: {
	userId: string;
	dinozId: number;
	dialogId: string;
	phaseId: string;
}): Promise<DialogPhaseResponse> {
	return prisma.$transaction(async tx => {
		const dialog = getDialogById(params.dialogId);
		if (
			isMonislGuardDialog(dialog.id) ||
			dialog.id === MBEGIN_OFFER_DIALOG_ID ||
			isMbeginJourneyDialog(dialog.id) ||
			isMonislResearchDialog(dialog.id) ||
			isMonislWarDialog(dialog.id) ||
			isMonislPeaceDialog(dialog.id)
		) {
			throw new ExpectedError('dialogNotAvailable');
		}
		// This dialogue has no resumable combat or persisted phase cursor.
		if (dialog.id === JOVEBOZE_ISLAND_DIALOG_ID && params.phaseId !== dialog.first) {
			throw new ExpectedError('dialogNotAvailable');
		}
		const phase = getDialogPhase(dialog, params.phaseId);
		const context = await buildDialogContext(tx, {
			userId: params.userId,
			dinozId: params.dinozId,
			dialog
		});
		const postFightState = getPostFightContinuationState(dialog, phase, context);
		if (postFightState === false) {
			throw new ExpectedError(`Dialog fight continuation "${dialog.id}:${phase.id}" has not been completed`);
		}
		if (postFightState !== true) {
			await assertDialogAvailability(tx, dialog, params.userId, params.dinozId);
		}
		return enterDialogPhase(tx, dialog, phase, params.userId, params.dinozId, {
			applySpecials: false,
			applyEffects: false,
			advanceTalkMission: false
		});
	});
}
