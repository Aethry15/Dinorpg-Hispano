import { createHmac, randomBytes } from 'node:crypto';
import type { Prisma } from '../../../prisma/index.js';

type Tx = Prisma.TransactionClient;

export const BETA_PILOT_CAPACITY = 7;

export function betaInvitationHash(key: Uint8Array, input: string): string | null {
	const normalized = input.trim().toLowerCase().replaceAll('-', '');
	if (!/^[a-f0-9]{24}$/u.test(normalized)) return null;
	return createHmac('sha256', key).update('beta-pilot-invitation:').update(normalized).digest('hex');
}

export function newBetaInvitationCode() {
	return randomBytes(12).toString('hex').match(/.{4}/gu)!.join('-');
}

export async function findOpenBetaInvitation(tx: Tx, campaignId: string, codeHash: string) {
	const [row] = await tx.$queryRaw<{ id: string }[]>`
		SELECT "id" FROM "BetaPilotInvitation"
		WHERE "campaignId" = ${campaignId} AND "codeHash" = ${codeHash} AND "expiresAt" > clock_timestamp()
			AND "revokedAt" IS NULL AND "receiptId" IS NULL
	`;
	return row?.id;
}

export async function attachBetaInvitation(tx: Tx, requestId: string, invitationId: string) {
	await tx.$executeRaw`
		UPDATE "BetaAdmissionRequest" SET "pilotInvitationId" = ${invitationId}::uuid WHERE "id" = ${requestId}::uuid
	`;
}

export async function openBetaInvitationForRequest(tx: Tx, requestId: string, campaignId: string) {
	const [row] = await tx.$queryRaw<{ id: string }[]>`
		SELECT i."id" FROM "BetaPilotInvitation" i
		JOIN "BetaAdmissionRequest" r ON r."pilotInvitationId" = i."id"
		WHERE r."id" = ${requestId}::uuid AND i."campaignId" = ${campaignId} AND r."campaignId" = i."campaignId"
			AND i."expiresAt" > clock_timestamp() AND i."revokedAt" IS NULL AND i."receiptId" IS NULL
	`;
	return row?.id;
}

export async function consumeBetaInvitation(tx: Tx, invitationId: string, receiptId: string) {
	const count = await tx.$executeRaw`
		UPDATE "BetaPilotInvitation" SET "receiptId" = ${receiptId}::uuid
		WHERE "id" = ${invitationId}::uuid AND "receiptId" IS NULL AND "revokedAt" IS NULL
			AND "expiresAt" > clock_timestamp()
	`;
	if (count !== 1) throw new Error('Beta invitation no longer available');
}
