import { randomUUID } from 'node:crypto';

import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { z } from 'zod';

import type { AdminOperation, Prisma, StaffIdentity } from '../../../prisma/index.js';
import { isLiveFlow, STAFF_REAUTH_MS, type StaffAccess } from '../Staff/access.js';
import { opaqueStaffToken, staffDigest, staffTokenHash } from '../Staff/crypto.js';
import { availableSeats, BETA_CAMPAIGN, BETA_MAX_CAPACITY, countAdmitted, lockAdmissionCampaign, OFFICIAL_CAMPAIGN } from './admission.js';
import { firstFounderReceipts, FOUNDER_LIMIT } from './founderEligibility.js';

type Tx = Prisma.TransactionClient;
export const admissionChange = z.discriminatedUnion('kind', [
	z
		.object({
			kind: z.literal('configure'),
			revision: z.number().int().nonnegative(),
			open: z.boolean(),
			capacity: z.number().int().min(1).max(BETA_MAX_CAPACITY),
			documentSetId: z.uuid().nullable()
		})
		.strict()
		.refine(change => !change.open || change.documentSetId !== null),
	z.object({ kind: z.literal('historical'), revision: z.number().int().nonnegative(), userId: z.uuid() }).strict(),
	z.object({ kind: z.literal('founderGem'), revision: z.number().int().nonnegative(), userId: z.uuid() }).strict()
]);
type Change = z.infer<typeof admissionChange>;
export const admissionPhase = z.enum(['APPROVE', 'EXECUTE']);
type Phase = z.infer<typeof admissionPhase>;
type Capacity = 'ADMISSION_READ' | 'ADMISSION_PROPOSE' | 'ADMISSION_APPROVE' | 'ADMISSION_EXECUTE';
const ACTION = 'BETA_ADMISSION';
export const FOUNDER_GEM_SCOPE = BETA_CAMPAIGN + ':founder-gem';

const validRole = {
	ADMISSION_READ: ['STAFF_OWNER', 'STAFF_ADMIN'],
	ADMISSION_PROPOSE: ['STAFF_ADMIN'],
	ADMISSION_APPROVE: ['STAFF_OWNER'],
	ADMISSION_EXECUTE: ['STAFF_ADMIN']
};

async function admittedStaff(tx: Tx, actor: StaffIdentity, capability: Capacity, campaignId: string, change?: Change) {
	if ((campaignId === OFFICIAL_CAMPAIGN && change && change.kind !== 'configure') || actor.state !== 'ACTIVE' || !validRole[capability].includes(actor.role)) return false;
	return Boolean(
		await tx.staffPermissionScope.findUnique({
			where: {
				staffId_capability_scopeKind_scopeKey: {
					staffId: actor.id,
					capability,
					scopeKind: 'BETA_ADMISSION',
					scopeKey: change?.kind === 'founderGem' ? FOUNDER_GEM_SCOPE : campaignId
				}
			}
		})
	);
}

function capabilityFor(phase: Phase): Capacity {
	return phase === 'APPROVE' ? 'ADMISSION_APPROVE' : 'ADMISSION_EXECUTE';
}

function hash(change: Change) {
	return change.kind === 'configure'
		? staffDigest(
				ACTION,
				change.kind,
				String(change.revision),
				String(change.open),
				String(change.capacity),
				change.documentSetId ?? ''
			)
		: staffDigest(ACTION, change.kind, String(change.revision), change.userId);
}

async function lockOperation(tx: Tx, id: string, campaignId: string) {
	await tx.$queryRaw`SELECT "id" FROM "AdminOperation" WHERE "id" = ${id}::uuid FOR UPDATE`;
	const op = await tx.adminOperation.findUnique({ where: { id } });
	return op?.action === ACTION && op.resource === campaignId ? op : null;
}

function eligible(op: AdminOperation, actor: StaffIdentity, phase: Phase) {
	return phase === 'APPROVE'
		? op.state === 'PROPOSED' && op.proposerId !== actor.id
		: op.state === 'APPROVED' && op.approverId !== actor.id;
}

type ProofBinding = {
	purpose: string;
	staffId: string;
	generation: bigint;
	factorId: string | null;
	sessionHash: string | null;
	operationId: string | null;
	action: string | null;
	resource: string | null;
	requestHash: string | null;
};

function matches(
	proof: ProofBinding,
	actor: StaffIdentity,
	session: { tokenHash: string; factorId: string },
	op: AdminOperation,
	phase: Phase
) {
	return (
		proof.purpose === 'REAUTH' &&
		proof.staffId === actor.id &&
		proof.generation === actor.generation &&
		proof.factorId === session.factorId &&
		proof.sessionHash === session.tokenHash &&
		proof.operationId === op.id &&
		proof.action === phase &&
		proof.resource === op.resource &&
		proof.requestHash === op.requestHash
	);
}

async function audit(
	tx: Tx,
	actor: StaffIdentity,
	op: AdminOperation,
	capability: Capacity,
	event: string,
	transition?: { before: Prisma.InputJsonObject; after: Prisma.InputJsonObject }
) {
	await tx.adminAuditEvent.create({
		data: {
			actorId: actor.id,
			actorRole: actor.role,
			category: 'SECURITY',
			capability,
			event: 'ADMISSION_' + event,
			target: op.resource,
			caseId: op.caseId,
			operationId: op.id,
			reason: op.reason,
			authorizationRef: op.authorizationRef,
			receiptRef: op.receiptRef,
			result: event,
			...transition
		}
	});
}

export function createAdmissionOperations(access: StaffAccess, campaignId = BETA_CAMPAIGN) {
	async function read(token: string | undefined) {
		return access.withSession(token, async (tx, actor) => {
			if (!(await admittedStaff(tx, actor, 'ADMISSION_READ', campaignId))) return null;
			const campaign = await lockAdmissionCampaign(tx, campaignId);
			if (!campaign) return null;
			const admitted = await countAdmitted(tx, campaignId);
			return {
				open: campaign.open,
				capacity: campaign.capacity,
				revision: campaign.revision,
				documentSetId: campaign.documentSetId,
				admitted,
				available: availableSeats(campaign.capacity, admitted),
				documents: await tx.betaAdmissionDocumentSet.findMany({
					select: { id: true, termsVersion: true, privacyVersion: true, betaVersion: true },
					orderBy: { publishedAt: 'desc' }
				})
			};
		});
	}

	async function propose(token: string | undefined, caseId: string, key: string, reason: string, change: Change) {
		return access.withSession(token, async (tx, actor) => {
			if (!(await admittedStaff(tx, actor, 'ADMISSION_PROPOSE', campaignId, change))) return null;
			const support = await tx.supportCase.findUnique({
				where: { id: caseId },
				select: { state: true, subjectRef: true }
			});
			if (support?.state !== 'OPEN' || support.subjectRef !== campaignId) return null;
			const campaign = await lockAdmissionCampaign(tx, campaignId);
			const unique = { proposerId: actor.id, action: ACTION, idempotencyKey: key };
			const previous = await tx.adminOperation.findUnique({ where: { proposerId_action_idempotencyKey: unique } });
			if (previous)
				return previous.requestHash === hash(change) && previous.caseId === caseId && previous.reason === reason
					? { id: previous.id, state: previous.state }
					: null;
			if (!campaign || change.revision !== campaign.revision) return null;
			const op = await tx.adminOperation.create({
				data: {
					...unique,
					resource: campaignId,
					caseId,
					reason,
					requestHash: hash(change)
				}
			});
			await audit(tx, actor, op, 'ADMISSION_PROPOSE', 'PROPOSED');
			return { id: op.id, state: op.state };
		});
	}

	async function challenge(token: string | undefined, id: string, phase: Phase, change: Change) {
		return access.withSession(token, async (tx, actor, session) => {
			const op = await lockOperation(tx, id, campaignId);
			const now = await access.clock(tx);
			if (
				!op ||
				now >= session.expiresAt ||
				hash(change) !== op.requestHash ||
				!eligible(op, actor, phase) ||
				!(await admittedStaff(tx, actor, capabilityFor(phase), campaignId, change))
			)
				return null;
			const handle = opaqueStaffToken();
			await tx.staffChallenge.create({
				data: {
					tokenHash: staffDigest('challenge', handle),
					staffId: actor.id,
					factorId: session.factorId,
					purpose: 'REAUTH',
					sessionHash: session.tokenHash,
					generation: actor.generation,
					operationId: op.id,
					action: phase,
					resource: campaignId,
					requestHash: op.requestHash,
					createdAt: now,
					expiresAt: new Date(Math.min(now.getTime() + STAFF_REAUTH_MS, session.expiresAt.getTime()))
				}
			});
			return { handle };
		});
	}

	async function verify(
		token: string | undefined,
		id: string,
		phase: Phase,
		change: Change,
		handle: string,
		code: string,
		origin: string
	) {
		const tokenHash = staffTokenHash('challenge', handle);
		if (!tokenHash) return null;
		return access.withSession(
			token,
			async (tx, actor, session) => {
				const op = await lockOperation(tx, id, campaignId);
				const proof = await tx.staffChallenge.findUnique({ where: { tokenHash } });
				const now = await access.clock(tx);
				if (
					!op ||
					!proof ||
					now >= session.expiresAt ||
					proof.verifiedAt ||
					!isLiveFlow(proof, now) ||
					hash(change) !== op.requestHash ||
					!matches(proof, actor, session, op, phase) ||
					!eligible(op, actor, phase) ||
					!(await admittedStaff(tx, actor, capabilityFor(phase), campaignId, change))
				)
					return null;
				if (!(await access.useTotp(tx, session.factor, code, now))) return null;
				await tx.staffChallenge.update({ where: { id: proof.id }, data: { verifiedAt: now } });
				await audit(tx, actor, op, capabilityFor(phase), 'REAUTH_' + proof.id);
				return true;
			},
			{ purpose: 'reauth', origin }
		);
	}

	async function apply(token: string | undefined, id: string, phase: Phase, change: Change, handle: string) {
		const tokenHash = staffTokenHash('challenge', handle);
		if (!tokenHash) return null;
		return access.withSession(token, async (tx, actor, session) => {
			const op = await lockOperation(tx, id, campaignId);
			const proof = await tx.staffChallenge.findUnique({ where: { tokenHash } });
			if (
				!op ||
				!proof?.verifiedAt ||
				hash(change) !== op.requestHash ||
				!matches(proof, actor, session, op, phase) ||
				!(await admittedStaff(tx, actor, capabilityFor(phase), campaignId, change))
			)
				return null;
			if (proof.consumedAt) {
				if (phase === 'APPROVE' && op.approverId === actor.id) return { state: op.state };
				if (phase === 'EXECUTE' && op.executorId === actor.id && op.state === 'APPLIED')
					return { state: op.state, receipt: op.receiptRef };
				return null;
			}
			const support = await tx.supportCase.findUnique({
				where: { id: op.caseId },
				select: { state: true, subjectRef: true }
			});
			if (support?.state !== 'OPEN' || support.subjectRef !== campaignId) return null;
			const campaign = await lockAdmissionCampaign(tx, campaignId);
			const now = await access.clock(tx);
			if (
				!campaign ||
				now >= session.expiresAt ||
				!isLiveFlow(proof, now) ||
				!eligible(op, actor, phase) ||
				campaign.revision !== change.revision
			)
				return null;
			if (phase === 'APPROVE') {
				const approved = await tx.adminOperation.update({
					where: { id: op.id },
					data: {
						state: 'APPROVED',
						approverId: actor.id,
						authorizationRef: staffDigest('admission-approval', op.id, actor.id, String(actor.generation))
					}
				});
				await tx.staffChallenge.update({ where: { id: proof.id }, data: { consumedAt: now } });
				await audit(tx, actor, approved, 'ADMISSION_APPROVE', 'APPROVED');
				return { state: approved.state };
			}
			if (!op.approverId || op.approverId === op.proposerId) return null;
			await tx.$queryRaw`SELECT "id" FROM "StaffIdentity" WHERE "id" = ${op.approverId}::uuid FOR SHARE NOWAIT`;
			const approver = await tx.staffIdentity.findUnique({ where: { id: op.approverId } });
			if (
				!approver ||
				!(await admittedStaff(tx, approver, 'ADMISSION_APPROVE', campaignId, change)) ||
				op.authorizationRef !== staffDigest('admission-approval', op.id, approver.id, String(approver.generation))
			)
				return null;

			const admitted = await countAdmitted(tx, campaignId);
			const before = {
				open: campaign.open,
				capacity: campaign.capacity,
				documentSetId: campaign.documentSetId,
				revision: campaign.revision,
				admitted
			};
			if (change.kind === 'configure') {
				if (
					change.documentSetId === null
						? change.open || campaign.documentSetId !== null
						: !(await tx.betaAdmissionDocumentSet.findUnique({
								where: { id: change.documentSetId },
								select: { id: true }
							}))
				)
					return null;
				await tx.betaAdmissionCampaign.update({
					where: { id: campaign.id },
					data: {
						open: change.open,
						capacity: change.capacity,
						documentSetId: change.documentSetId,
						revision: { increment: 1 },
						epoch: {
							increment: (campaign.open && !change.open) || campaign.documentSetId !== change.documentSetId ? 1 : 0
						}
					}
				});
			} else if (change.kind === 'historical') {
				if (
					!campaign.capacity ||
					admitted >= campaign.capacity ||
					(await tx.betaAdmissionReceipt.findUnique({
						where: { campaignId_accountId: { campaignId: campaign.id, accountId: change.userId } }
					}))
				)
					return null;
				const users = await tx.$queryRaw<
					{ id: string }[]
				>`SELECT id FROM "User" WHERE id = ${change.userId}::uuid FOR KEY SHARE`;
				if (!users.length) return null;
				await tx.betaAdmissionReceipt.create({
					data: {
						campaignId: campaign.id,
						accountId: change.userId,
						userId: change.userId,
						grantedAt: now
					}
				});
				await tx.betaAdmissionCampaign.update({ where: { id: campaign.id }, data: { revision: { increment: 1 } } });
			} else {
				const recipients = await firstFounderReceipts(tx, campaign.id);
				const recipient = recipients.find(row => row.accountId === change.userId && row.userId === change.userId);
				const awards = await tx.adminAuditEvent.count({
					where: { target: campaign.id, event: 'ADMISSION_FOUNDER_GEM_GRANTED', result: 'FOUNDER_GEM_GRANTED' }
				});
				if (!recipient || awards >= FOUNDER_LIMIT) return null;
				const { count } = await tx.userRewards.createMany({
					data: { rewardId: Reward.FOUNDER_GEM, userId: change.userId },
					skipDuplicates: true
				});
				if (count !== 1) return null;
				const applied = await recordApplied(tx, op, actor, proof.id, now);
				const award = {
					accountId: change.userId,
					admissionReceiptId: recipient.id,
					rewardId: Reward.FOUNDER_GEM
				};
				await audit(tx, actor, applied, 'ADMISSION_EXECUTE', 'FOUNDER_GEM_GRANTED', {
					before: { ...award, granted: false },
					after: { ...award, granted: true }
				});
				return { state: applied.state, receipt: applied.receiptRef };
			}
			const applied = await recordApplied(tx, op, actor, proof.id, now);
			const after =
				change.kind === 'configure'
					? {
							...before,
							open: change.open,
							capacity: change.capacity,
							documentSetId: change.documentSetId,
							revision: campaign.revision + 1
						}
					: { ...before, admitted: admitted + 1, revision: campaign.revision + 1 };
			await audit(tx, actor, applied, 'ADMISSION_EXECUTE', 'APPLIED', { before, after });
			return { state: applied.state, receipt: applied.receiptRef };
		});
	}

	return { read, propose, challenge, verify, apply };
}

async function recordApplied(tx: Tx, op: AdminOperation, actor: StaffIdentity, proofId: string, now: Date) {
	const applied = await tx.adminOperation.update({
		where: { id: op.id },
		data: { state: 'APPLIED', executorId: actor.id, receiptRef: randomUUID() }
	});
	await tx.staffChallenge.update({ where: { id: proofId }, data: { consumedAt: now } });
	return applied;
}
