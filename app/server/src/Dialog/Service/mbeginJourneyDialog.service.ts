import {
	MBEGIN_COUSIN_DIALOG_ID,
	MBEGIN_PORT_DIALOG_ID
} from '@dinorpg/core/models/dialogs/data/mbeginJourney.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import type { RuntimeDialog } from '@dinorpg/core/models/dialogs/dialogRuntime.js';
import type { MbeginActionId } from '@dinorpg/core/models/scenarios/data/mbeginScenario.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import {
	applyMbeginActionTx,
	type MbeginView,
	readMbeginJourneyTx
} from '../../Scenario/Service/mbeginProgress.service.js';
import { buildDialogContext, type DialogContext } from '../Controller/dialog.context.js';
import { assertMbeginOfferLinkProof, createMbeginOfferLinkProof } from './mbeginOfferProof.js';

type JourneyStep = {
	progression: number;
	text: string;
	objective: string;
	action?: Exclude<MbeginActionId, 'start'>;
	wait?: 'firstWait' | 'secondWait';
};

const steps: Record<string, readonly JourneyStep[]> = {
	[MBEGIN_PORT_DIALOG_ID]: [
		{ progression: 1, text: 'portIntro', objective: 'talkPort', action: 'instructions' },
		{ progression: 2, text: 'instructions', objective: 'takeBriefcase', action: 'takeBriefcase' },
		{ progression: 3, text: 'takeBriefcase', objective: 'goMarket' },
		{ progression: 10, text: 'portHandBack', objective: 'handBack', action: 'handBack' },
		{ progression: 13, text: 'completed', objective: 'enterSewers' }
	],
	[MBEGIN_COUSIN_DIALOG_ID]: [
		{ progression: 3, text: 'marketIntro', objective: 'talkMarket', action: 'askCousin' },
		{ progression: 5, text: 'askCousin', objective: 'waitMarket', action: 'finishFirstWait', wait: 'firstWait' },
		{ progression: 6, text: 'finishFirstWait', objective: 'talkMarket', action: 'askAgain' },
		{ progression: 7, text: 'askAgain', objective: 'waitMarket', action: 'finishSecondWait', wait: 'secondWait' },
		{ progression: 8, text: 'finishSecondWait', objective: 'talkMarket', action: 'returnInstructions' },
		{ progression: 9, text: 'returnInstructions', objective: 'takeReturnBriefcase', action: 'takeReturnBriefcase' },
		{ progression: 10, text: 'takeReturnBriefcase', objective: 'returnPort' }
	]
};

async function readJourneyStep(tx: Prisma.TransactionClient, dialog: RuntimeDialog, context: DialogContext) {
	const view = await readMbeginJourneyTx(tx, context.user.id, context.dinoz.id, dialog.place, context.now);
	const step = steps[dialog.id]?.find(candidate => candidate.progression === view?.progression);
	return view && step ? { view, step } : null;
}

export async function canShowMbeginJourney(
	tx: Prisma.TransactionClient,
	dialog: RuntimeDialog,
	context: DialogContext
) {
	return (await readJourneyStep(tx, dialog, context)) !== null;
}

function renderJourney(dialog: RuntimeDialog, context: DialogContext, view: MbeginView, step: JourneyStep) {
	const phaseId = `step${step.progression}`;
	const waiting = Boolean(step.wait && !view[step.wait].satisfied);
	const link = waiting ? 'refreshWait' : step.action;
	const remainingWaitMs = waiting && step.wait ? view[step.wait].remainingMs : null;
	return {
		dialogId: dialog.id,
		phaseId,
		name: dialog.name,
		text: `npc.mbeginJourney.${step.text}`,
		fast: false,
		contextualObjective: {
			text: `npc.mbeginJourney.objective.${step.objective}`,
			...(remainingWaitMs !== null && { remainingWaitMs })
		},
		pnj: dialog.pnj,
		links: link
			? [
					{
						id: link,
						text: `npc.mbeginJourney.choice.${link}`,
						confirm: false,
						sequenceProof: createMbeginOfferLinkProof(context, phaseId, link)
					}
				]
			: [],
		actions: {}
	} satisfies DialogPhaseResponse;
}

export async function interactWithMbeginJourney(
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
	const current = await readJourneyStep(tx, dialog, context);
	if (!current) throw new ExpectedError('dialogNotAvailable');
	const { step, view } = current;
	if (params.linkId === undefined) return renderJourney(dialog, context, view, step);

	if (params.phaseId !== `step${step.progression}`) throw new ExpectedError('dialogNotAvailable');
	assertMbeginOfferLinkProof(context, params.phaseId, params.linkId, params.sequenceProof);
	// A refresh requested when the wait was pending is still a pure read after expiry.
	if (params.linkId === 'refreshWait' && step.wait) return renderJourney(dialog, context, view, step);
	if (!step.action || params.linkId !== step.action || (step.wait && !view[step.wait].satisfied)) {
		throw new ExpectedError('dialogNotAvailable');
	}
	const result = await applyMbeginActionTx(tx, params.userId, params.dinozId, step.action, context.now);
	if (result.kind !== 'applied') throw new ExpectedError('dialogNotAvailable');
	const next = await readJourneyStep(tx, dialog, context);
	if (!next) throw new ExpectedError('dialogNotAvailable');
	return renderJourney(dialog, context, next.view, next.step);
}
