import { createHmac, timingSafeEqual } from 'node:crypto';

import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { GLOBAL } from '../../context.js';
import type { DialogContext } from '../Controller/dialog.context.js';

const OFFER_PROOF_TTL_MS = 15 * 60_000;

function signOfferLink(context: DialogContext, phaseId: string, linkId: string, expiresAt: number): string {
	const payload = JSON.stringify([
		'monisl-mbegin-offer-v1',
		context.user.id,
		context.dinoz.id,
		context.dialog.id,
		phaseId,
		linkId,
		expiresAt
	]);
	return createHmac('sha256', GLOBAL.config.secrets.jwt).update(payload).digest('base64url');
}

export function createMbeginOfferLinkProof(context: DialogContext, phaseId: string, linkId: string): string {
	const expiresAt = context.now.getTime() + OFFER_PROOF_TTL_MS;
	return `${expiresAt}.${signOfferLink(context, phaseId, linkId, expiresAt)}`;
}

export function assertMbeginOfferLinkProof(
	context: DialogContext,
	phaseId: string,
	linkId: string,
	proof: string | undefined
): number {
	const match = proof?.match(/^(\d{13})\.([A-Za-z0-9_-]{43})$/);
	if (!match) throw new ExpectedError('dialogNotAvailable');
	const expiresAt = Number(match[1]);
	const expected = signOfferLink(context, phaseId, linkId, expiresAt);
	if (expiresAt <= context.now.getTime() || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(expected))) {
		throw new ExpectedError('dialogNotAvailable');
	}
	return expiresAt;
}
