import { createHmac, timingSafeEqual } from 'node:crypto';

import {
	MONISL_FRUTOX_GUARD,
	MONISL_VEGETOX_GUARD,
	monislGuardCondition
} from '@dinorpg/core/models/dialogs/data/monislGuards.dialog.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import { GLOBAL } from '../../context.js';
import {
	patchMonislScenarioStateTx,
	readMonislScenarioState
} from '../../Scenario/Service/monislScenarioState.service.js';
import { checkDialogCondition } from '../../utils/conditions/checkDialogCondition.js';
import type { DialogContext } from '../Controller/dialog.context.js';

async function getEligibleAccount(tx: Prisma.TransactionClient, context: DialogContext) {
	if (!checkDialogCondition(monislGuardCondition, context) || context.dinoz.life <= 0) return;
	const dinoz = await tx.dinoz.findFirst({
		where: {
			id: context.dinoz.id,
			userId: context.user.id,
			state: null,
			concentration: null
		},
		select: { id: true }
	});
	if (!dinoz) return;
	const scenario = await readMonislScenarioState(tx, context.user.id);
	if (scenario.kind === 'v2' && scenario.state.account.hotpanConsumedAt) return scenario.state.account;
}

export async function canUseMonislGuard(tx: Prisma.TransactionClient, context: DialogContext): Promise<boolean> {
	return Boolean(await getEligibleAccount(tx, context));
}

export async function grantMonislGuardFlag(tx: Prisma.TransactionClient, context: DialogContext, phaseId: string) {
	const flag =
		context.dialog.id === MONISL_FRUTOX_GUARD && phaseId === 'why'
			? 'mgard1'
			: context.dialog.id === MONISL_VEGETOX_GUARD && phaseId === 'ok'
				? 'mgard2'
				: null;
	if (!flag) return;

	const account = await getEligibleAccount(tx, context);
	if (!account) throw new ExpectedError('dialogNotAvailable');
	if (account[flag]) return;
	await patchMonislScenarioStateTx(tx, context.user.id, { account: { [flag]: true } }, { preserveUpdatedAt: true });
}

const PROOF_TTL_MS = 15 * 60_000;

function signProof(context: DialogContext, phaseId: string, linkId: string, expiresAt: number): string {
	const payload = JSON.stringify([
		'monisl-vegetox-sequence-v1',
		context.user.id,
		context.dinoz.id,
		context.dialog.id,
		phaseId,
		linkId,
		expiresAt
	]);
	return createHmac('sha256', GLOBAL.config.secrets.jwt).update(payload).digest('base64url');
}

export function createVegetoxLinkProof(context: DialogContext, phaseId: string, linkId: string): string {
	const expiresAt = context.now.getTime() + PROOF_TTL_MS;
	return `${expiresAt}.${signProof(context, phaseId, linkId, expiresAt)}`;
}

export function assertVegetoxLinkProof(
	context: DialogContext,
	phaseId: string,
	linkId: string,
	proof: string | undefined
): void {
	const match = proof?.match(/^(\d{13})\.([A-Za-z0-9_-]{43})$/);
	const expiresAt = Number(match?.[1]);
	if (
		!match ||
		expiresAt <= context.now.getTime() ||
		!timingSafeEqual(Buffer.from(match[2]), Buffer.from(signProof(context, phaseId, linkId, expiresAt)))
	) {
		throw new ExpectedError('dialogNotAvailable');
	}
}
