import { createHmac } from 'node:crypto';

import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import bcrypt from 'bcrypt';

import type { Prisma } from '../../../prisma/index.js';
import { prisma } from '../prisma.js';
import { databaseStaffClock } from '../Staff/access.js';
import { SALT_ROUNDS } from '../User/Controller/createUser.controller.js';
import { ensureAccountIdentity } from '../User/Service/accountSession.service.js';
import { accountTokenHash, issueAccountToken } from '../User/Service/accountToken.service.js';
import { provisionUserTx } from '../User/Service/provisionUserTx.service.js';
import {
	attachBetaInvitation,
	BETA_PILOT_CAPACITY,
	betaInvitationHash,
	consumeBetaInvitation,
	findOpenBetaInvitation,
	openBetaInvitationForRequest
} from './pilotInvitation.js';
import {
	issueRegistrationCode,
	REGISTRATION_CODE_LENGTH,
	registrationCode,
	registrationCodeAttempt
} from './registrationCode.js';

export const BETA_CAMPAIGN = 'closed-beta';
export const OFFICIAL_CAMPAIGN = 'official-registration';
export const BETA_INITIAL_CAPACITY = 50;
export const BETA_MAX_CAPACITY = 2_147_483_647;
const DAY_MS = 24 * 60 * 60 * 1000;
type Tx = Prisma.TransactionClient;
export const admissionLanguages = ['ES', 'FR', 'EN', 'DE'] as const;
type AdmissionLanguage = (typeof admissionLanguages)[number];

export type AdmissionQaPolicy = {
	origin: string;
	attemptKey: Uint8Array;
	limits: { windowMs: number; identity: number; origin: number; volume: number };
	mail: (message: {
		to: string;
		purpose: 'beta-admission';
		token: string;
		language: AdmissionLanguage;
	}) => Promise<void>;
	allowedEmail?: (email: string) => boolean;
	invitationKey?: Uint8Array;
	publicBeta?: { siteKey: string; verifyChallenge: (token: string, ip: string) => Promise<boolean> };
	testClock?: (tx: Tx) => Promise<Date>;
	testAfterProvision?: (name: string) => void;
};

export type OfficialAdmissionPolicy = Pick<AdmissionQaPolicy, 'origin' | 'attemptKey' | 'limits' | 'mail'> & {
	registrationEnabled: boolean;
	documentsSha256?: string;
	siteKey: string;
	verifyChallenge: (token: string, ip: string) => Promise<boolean>;
};

type Application = {
	name: string;
	password: string;
	email: string;
	gameRulesVersion: string;
	documentSetId: string;
	language: AdmissionLanguage;
	invitationCode?: string;
	codeLength?: typeof REGISTRATION_CODE_LENGTH;
};

export async function lockAdmissionCampaign(tx: Tx, campaignId = BETA_CAMPAIGN) {
	await tx.$queryRaw`SELECT "id" FROM "BetaAdmissionCampaign" WHERE "id" = ${campaignId} FOR UPDATE`;
	return tx.betaAdmissionCampaign.findUnique({ where: { id: campaignId } });
}

export function countAdmitted(tx: Tx, campaignId = BETA_CAMPAIGN) {
	return tx.betaAdmissionReceipt.count({ where: { campaignId } });
}

export function availableSeats(capacity: number | null, admitted: number) {
	return Math.max(0, (capacity ?? 0) - admitted);
}

export async function getAdmissionStatus(official?: OfficialAdmissionPolicy) {
	const campaign = await prisma.betaAdmissionCampaign.findUnique({
		where: { id: official ? OFFICIAL_CAMPAIGN : BETA_CAMPAIGN },
		select: {
			open: true,
			documentSetId: true,
			capacity: true,
			_count: { select: { receipts: true } },
			documentSet: { select: { sha256: true } }
		}
	});
	const capacity = campaign?.capacity ?? null;
	const admitted = campaign?._count.receipts ?? 0;
	const available = availableSeats(capacity, admitted);
	const authorized =
		!official ||
		(official.registrationEnabled &&
			official.documentsSha256 &&
			official.documentsSha256 === campaign?.documentSet?.sha256);
	return {
		open: Boolean(authorized && campaign?.open && campaign.documentSetId && available),
		capacity,
		admitted,
		available
	};
}

export async function admissionDocuments(
	language: AdmissionLanguage,
	includeClosed = false,
	official?: OfficialAdmissionPolicy
) {
	const campaignId = official ? OFFICIAL_CAMPAIGN : BETA_CAMPAIGN;
	const campaign = await prisma.betaAdmissionCampaign.findUnique({
		where: { id: campaignId },
		include: { documentSet: true }
	});
	if (
		!campaign?.documentSet ||
		(!official && !campaign.capacity) ||
		(official && official.documentsSha256 !== campaign.documentSet.sha256) ||
		(!includeClosed &&
			(!campaign.open ||
				!campaign.capacity ||
				(official && !official.registrationEnabled) ||
				(await prisma.betaAdmissionReceipt.count({ where: { campaignId } })) >= campaign.capacity))
	)
		return null;
	const { id, termsVersion, privacyVersion, betaVersion, materials } = campaign.documentSet;
	if (typeof materials !== 'object' || !materials || Array.isArray(materials)) return null;
	const localized = materials[language];
	if (typeof localized !== 'object' || !localized || Array.isArray(localized)) return null;
	const { terms, privacy, beta } = localized;
	if (typeof terms !== 'string' || typeof privacy !== 'string' || typeof beta !== 'string') return null;
	return { id, termsVersion, privacyVersion, betaVersion, terms, privacy, beta };
}

export function createAdmission(policy: AdmissionQaPolicy, official?: OfficialAdmissionPolicy) {
	const campaignId = official ? OFFICIAL_CAMPAIGN : BETA_CAMPAIGN;
	const gatedPublic = Boolean(policy.publicBeta || official);
	if (
		process.env.NODE_ENV !== (official ? 'production' : 'test') ||
		(official &&
			(policy.testClock ||
				policy.testAfterProvision ||
				policy.allowedEmail ||
				policy.invitationKey ||
				policy.publicBeta)) ||
		policy.attemptKey.byteLength !== 32 ||
		(policy.invitationKey !== undefined && policy.invitationKey.byteLength !== 32) ||
		(policy.publicBeta && (policy.allowedEmail || policy.invitationKey || !policy.publicBeta.siteKey)) ||
		!Object.values(policy.limits).every(value => Number.isSafeInteger(value) && value > 0) ||
		policy.limits.windowMs > DAY_MS
	)
		throw new Error('Invalid isolated admission policy');
	const clock = policy.testClock ?? databaseStaffClock;
	const isOfficiallyAuthorized = async (tx: Tx, documentSetId: string | null) => {
		if (!official) return true;
		return Boolean(
			official.registrationEnabled &&
			official.documentsSha256 &&
			documentSetId &&
			(await tx.betaAdmissionDocumentSet.findUnique({ where: { id: documentSetId }, select: { sha256: true } }))
				?.sha256 === official.documentsSha256
		);
	};
	const invalidCapacity = (capacity: number) => Boolean(policy.invitationKey && capacity > BETA_PILOT_CAPACITY);
	const pseudonym = (kind: string, value: string) =>
		createHmac('sha256', policy.attemptKey)
			.update(JSON.stringify([official ? 'official-admission' : 'beta-admission', kind, value]))
			.digest('hex');

	async function underLimit(tx: Tx, now: Date, candidate: { name: string; identityHash: string }, originHash: string) {
		const cutoff = new Date(now.getTime() - policy.limits.windowMs);
		// The campaign is locked before checking issuance, including reissues, in every instance.
		const [counts] = await tx.$queryRaw<{ volume: number; origin: number; identity: number }[]>`
			SELECT count(*)::int AS volume,
				count(*) FILTER (WHERE r."originHash" = ${originHash})::int AS origin,
				count(*) FILTER (WHERE r."identityHash" = ${candidate.identityHash} OR r."name" = ${candidate.name})::int AS identity
			FROM "BetaAdmissionRequest" r
			CROSS JOIN LATERAL unnest(array_prepend(r."issuedAt", r."reissuedAt")) AS issued(at)
			WHERE r."campaignId" = ${campaignId} AND r."expiresAt" > ${cutoff} AND issued.at > ${cutoff}`;
		return (
			counts.volume < policy.limits.volume &&
			counts.origin < policy.limits.origin &&
			counts.identity < policy.limits.identity
		);
	}

	async function request(input: Application, origin: string) {
		if (official && !official.registrationEnabled) return { status: 'unavailable' as const };
		if (policy.allowedEmail && !policy.allowedEmail(input.email)) return { status: 'unavailable' as const };
		if (Buffer.byteLength(input.password) > 72) return { status: 'unavailable' as const };
		const codeHash = policy.invitationKey ? betaInvitationHash(policy.invitationKey, input.invitationCode ?? '') : null;
		if (policy.invitationKey && !codeHash) return { status: 'unavailable' as const };
		const passwordHash = codeHash ? null : await bcrypt.hash(input.password, SALT_ROUNDS);
		const handle = issueAccountToken('beta-request');
		const credential =
			official && input.codeLength === REGISTRATION_CODE_LENGTH
				? issueRegistrationCode(policy.attemptKey, handle.tokenHash)
				: issueAccountToken('beta-admission');
		return prisma.$transaction(async tx => {
			const campaign = await lockAdmissionCampaign(tx, campaignId);
			const now = await clock(tx);
			if (
				!campaign?.open ||
				!campaign.capacity ||
				invalidCapacity(campaign.capacity) ||
				campaign.documentSetId !== input.documentSetId ||
				!(await isOfficiallyAuthorized(tx, campaign.documentSetId)) ||
				(await countAdmitted(tx, campaignId)) >= campaign.capacity
			)
				return { status: 'unavailable' as const };
			const identityHash = pseudonym('email', input.email.toLowerCase());
			const originHash = pseudonym('origin', origin);
			if (!(await underLimit(tx, now, { name: input.name, identityHash }, originHash)))
				return { status: 'limited' as const };
			const invitationId = codeHash && (await findOpenBetaInvitation(tx, campaign.id, codeHash));
			if (policy.invitationKey && !invitationId) return { status: 'unavailable' as const };
			// Alias availability is checked only after ownership of the submitted mailbox is proved.
			const pending = await tx.betaAdmissionRequest.create({
				select: { id: true },
				data: {
					campaignId: campaign.id,
					documentSetId: input.documentSetId,
					epoch: campaign.epoch,
					name: input.name,
					email: input.email,
					passwordHash: passwordHash ?? (await bcrypt.hash(input.password, SALT_ROUNDS)),
					identityHash,
					originHash,
					handleHash: handle.tokenHash,
					credentialHash: credential.tokenHash,
					language: input.language,
					gameRulesVersion: input.gameRulesVersion,
					issuedAt: now,
					acceptedAt: now,
					expiresAt: new Date(now.getTime() + DAY_MS),
					reissuedAt: []
				}
			});
			if (invitationId) await attachBetaInvitation(tx, pending.id, invitationId);
			return {
				status: 'accepted' as const,
				handle: handle.token,
				message: {
					to: input.email,
					purpose: 'beta-admission' as const,
					token: credential.token,
					language: input.language
				}
			};
		});
	}

	async function reissue(handle: string, origin: string) {
		if (official && !official.registrationEnabled) return null;
		const handleHash = accountTokenHash(handle, 'beta-request');
		if (!handleHash) return null;
		const originHash = pseudonym('origin', origin);
		return prisma.$transaction(async tx => {
			const campaign = await lockAdmissionCampaign(tx, campaignId);
			const now = await clock(tx);
			const pending = await tx.betaAdmissionRequest.findUnique({ where: { handleHash } });
			if (
				!campaign?.open ||
				!campaign.capacity ||
				invalidCapacity(campaign.capacity) ||
				!pending ||
				(policy.allowedEmail && !policy.allowedEmail(pending.email)) ||
				pending.originHash !== originHash ||
				pending.campaignId !== campaign.id ||
				pending.epoch !== campaign.epoch ||
				pending.documentSetId !== campaign.documentSetId ||
				pending.consumedAt ||
				pending.expiresAt <= now ||
				!(await isOfficiallyAuthorized(tx, campaign.documentSetId)) ||
				(await countAdmitted(tx, campaignId)) >= campaign.capacity ||
				!(await underLimit(tx, now, pending, originHash))
			)
				return null;
			if (policy.invitationKey && !(await openBetaInvitationForRequest(tx, pending.id, campaign.id))) return null;
			const previous = official ? registrationCode(policy.attemptKey, handleHash, pending.credentialHash) : null;
			const credential = previous
				? issueRegistrationCode(policy.attemptKey, handleHash, previous.digest)
				: issueAccountToken('beta-admission');
			await tx.betaAdmissionRequest.update({
				where: { id: pending.id },
				data: { credentialHash: credential.tokenHash, reissuedAt: { push: now } }
			});
			return {
				to: pending.email,
				purpose: 'beta-admission' as const,
				token: credential.token,
				language: pending.language as AdmissionLanguage
			};
		});
	}

	async function confirm(credential: string, handle?: string) {
		if (official && !official.registrationEnabled) return false;
		const short = handle !== undefined;
		const hash = short
			? official && accountTokenHash(handle, 'beta-request')
			: accountTokenHash(credential, 'beta-admission');
		if (!hash) return false;
		return prisma.$transaction(async tx => {
			const campaign = await lockAdmissionCampaign(tx, campaignId);
			const now = await clock(tx);
			const pending = await tx.betaAdmissionRequest.findUnique({
				where: short ? { handleHash: hash } : { credentialHash: hash },
				include: { receipt: true }
			});
			if (!campaign || !pending || pending.campaignId !== campaign.id) return false;
			if (short) {
				if (pending.expiresAt <= now) return false;
				const attempt = registrationCodeAttempt(policy.attemptKey, hash, credential, pending.credentialHash);
				if (!attempt.matches) {
					// The campaign lock serializes guesses and reissues across server instances.
					if (attempt.next && !pending.consumedAt) {
						await tx.betaAdmissionRequest.update({
							where: { id: pending.id },
							data: { credentialHash: attempt.next }
						});
					}
					return false;
				}
			}
			if (pending.consumedAt) return Boolean(pending.receipt);
			const admitted = await countAdmitted(tx, campaignId);
			if (
				!campaign.open ||
				!campaign.capacity ||
				invalidCapacity(campaign.capacity) ||
				!pending.passwordHash ||
				(policy.allowedEmail && !policy.allowedEmail(pending.email)) ||
				pending.expiresAt <= now ||
				campaign.epoch !== pending.epoch ||
				campaign.documentSetId !== pending.documentSetId ||
				pending.gameRulesVersion !== GAME_RULES_VERSION ||
				!(await isOfficiallyAuthorized(tx, campaign.documentSetId)) ||
				admitted >= campaign.capacity
			)
				return false;
			const invitationId = policy.invitationKey && (await openBetaInvitationForRequest(tx, pending.id, campaign.id));
			if (policy.invitationKey && !invitationId) return false;
			if (
				(policy.allowedEmail || policy.invitationKey || gatedPublic) &&
				(await tx.betaAdmissionReceipt.findFirst({
					where: {
						campaignId: campaign.id,
						request: {
							OR: [{ identityHash: pending.identityHash }, { email: { equals: pending.email, mode: 'insensitive' } }]
						}
					},
					select: { id: true }
				}))
			)
				return false;
			if (await tx.user.findUnique({ where: { name: pending.name }, select: { id: true } })) return false;
			const user = await provisionUserTx(tx, {
				name: pending.name,
				passwordHash: pending.passwordHash,
				gameRulesVersion: pending.gameRulesVersion,
				welcomePack: gatedPublic
			});
			policy.testAfterProvision?.(user.name);
			await ensureAccountIdentity(tx, user.id);
			await tx.accountIdentity.update({
				where: { userId: user.id },
				data: { verifiedEmail: pending.email, verifiedAt: now }
			});
			const receipt = await tx.betaAdmissionReceipt.create({
				select: { id: true },
				data: {
					campaignId: campaign.id,
					requestId: pending.id,
					accountId: user.id,
					userId: user.id,
					documentSetId: pending.documentSetId,
					acceptedAt: pending.acceptedAt,
					language: pending.language,
					grantedAt: now
				}
			});
			if (invitationId) await consumeBetaInvitation(tx, invitationId, receipt.id);
			await tx.betaAdmissionRequest.update({
				where: { id: pending.id },
				data: { consumedAt: now, passwordHash: null, ...(gatedPublic ? { email: '' } : {}) }
			});
			if (gatedPublic && admitted + 1 === campaign.capacity) {
				await tx.betaAdmissionCampaign.update({
					where: { id: campaign.id },
					data: { open: false, revision: { increment: 1 } }
				});
			}
			return true;
		});
	}

	return { request, reissue, confirm };
}
