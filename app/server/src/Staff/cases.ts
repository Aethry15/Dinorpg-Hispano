import { randomUUID } from 'node:crypto';

import type { AdminOperation, Prisma, StaffAuditCategory, StaffIdentity, StaffRole } from '../../../prisma/index.js';
import { isLiveFlow, STAFF_REAUTH_MS, type StaffAccess } from './access.js';
import { opaqueStaffToken, staffDigest, staffTokenHash } from './crypto.js';

export type StaffCapability =
	'CASE_READ' | 'CASE_REVIEW_PROPOSE' | 'CASE_REVIEW_APPROVE' | 'CASE_REVIEW_EXECUTE' | 'CASE_AUDIT_READ';
type Tx = Prisma.TransactionClient;
type ReviewPhase = 'APPROVE' | 'EXECUTE';
type ScopedPrincipal = Pick<StaffIdentity, 'id' | 'role'>;
const REVIEW = 'CASE_REVIEW';
const allowedRoles: Record<StaffCapability, readonly StaffRole[]> = {
	CASE_READ: ['STAFF_OWNER', 'STAFF_ADMIN', 'STAFF_MODERATOR', 'STAFF_OPERATOR'],
	CASE_REVIEW_PROPOSE: ['STAFF_ADMIN', 'STAFF_MODERATOR'],
	CASE_REVIEW_APPROVE: ['STAFF_OWNER'],
	CASE_REVIEW_EXECUTE: ['STAFF_ADMIN'],
	CASE_AUDIT_READ: ['STAFF_OWNER', 'STAFF_ADMIN', 'STAFF_MODERATOR', 'STAFF_OPERATOR']
};

export async function staffCan(tx: Tx, staff: ScopedPrincipal, capability: StaffCapability, caseId: string) {
	if (!allowedRoles[capability].includes(staff.role)) return false;
	const scope = await tx.staffPermissionScope.findUnique({
		where: {
			staffId_capability_scopeKind_scopeKey: { staffId: staff.id, capability, scopeKind: 'CASE', scopeKey: caseId }
		}
	});
	if (!scope) return false;
	const current = await tx.supportCase.findUnique({
		where: { id: caseId },
		select: { assignedToId: true, subjectRef: true, openedById: true, appealOfId: true }
	});
	if (!current) return false;
	if (staff.role === 'STAFF_OPERATOR') return current.assignedToId === staff.id && current.subjectRef === null;
	if (staff.role === 'STAFF_MODERATOR' && current.assignedToId !== staff.id) return false;
	if (current.appealOfId && capability !== 'CASE_READ' && capability !== 'CASE_AUDIT_READ') {
		const original = await tx.supportCase.findUnique({
			where: { id: current.appealOfId },
			select: {
				openedById: true,
				assignedToId: true,
				operations: { select: { proposerId: true, approverId: true, executorId: true } }
			}
		});
		if (
			!original ||
			original.openedById === staff.id ||
			original.assignedToId === staff.id ||
			original.operations.some(op => [op.proposerId, op.approverId, op.executorId].includes(staff.id))
		)
			return false;
	}
	return true;
}

function scopedPhase(phase: ReviewPhase): StaffCapability {
	return phase === 'APPROVE' ? 'CASE_REVIEW_APPROVE' : 'CASE_REVIEW_EXECUTE';
}

function requestHash(caseId: string, revision: number) {
	return staffDigest('case-review', caseId, String(revision));
}

async function lockCase(tx: Tx, id: string) {
	await tx.$queryRaw`SELECT "id" FROM "SupportCase" WHERE "id" = ${id}::uuid FOR UPDATE`;
	return tx.supportCase.findUnique({ where: { id } });
}

async function lockOperation(tx: Tx, operationId: string) {
	const candidate = await tx.adminOperation.findUnique({ where: { id: operationId }, select: { caseId: true } });
	if (!candidate) return null;
	const supportCase = await lockCase(tx, candidate.caseId);
	await tx.$queryRaw`SELECT "id" FROM "AdminOperation" WHERE "id" = ${operationId}::uuid FOR UPDATE`;
	const op = await tx.adminOperation.findUnique({ where: { id: operationId } });
	return op && supportCase && op.caseId === supportCase.id && op.action === REVIEW && op.resource === supportCase.id
		? { op, supportCase }
		: null;
}

function eligible(op: AdminOperation, actor: ScopedPrincipal, phase: ReviewPhase) {
	if (phase === 'APPROVE') return op.state === 'PROPOSED' && op.proposerId !== actor.id;
	return op.state === 'APPROVED' && op.approverId !== actor.id;
}

export function appendCaseAudit(
	tx: Tx,
	actor: ScopedPrincipal,
	op: AdminOperation,
	phase: 'PROPOSED' | 'APPROVED' | 'APPLIED'
) {
	return tx.adminAuditEvent.create({
		data: {
			actorId: actor.id,
			actorRole: actor.role,
			category: 'SUPPORT',
			capability:
				phase === 'PROPOSED' ? 'CASE_REVIEW_PROPOSE' : scopedPhase(phase === 'APPROVED' ? 'APPROVE' : 'EXECUTE'),
			target: op.resource,
			event: phase,
			result: phase,
			caseId: op.caseId,
			operationId: op.id,
			reason: op.reason,
			authorizationRef: op.authorizationRef,
			receiptRef: op.receiptRef
		}
	});
}

type PatrimonyCategory = Extract<StaffAuditCategory, 'GOLD' | 'ITEMS' | 'DINOZ' | 'PROGRESS'>;
type EvidenceProjection = { quantity: number } | { present: boolean } | { stage: number };

export async function appendPatrimonyEvidence(
	tx: Tx,
	actor: ScopedPrincipal,
	operationId: string,
	category: PatrimonyCategory,
	before: EvidenceProjection,
	after: EvidenceProjection
) {
	// Evidence adapter for an already authorized transaction. There is no HTTP write path to this adapter.
	if (process.env.NODE_ENV !== 'test') throw new Error('QA evidence is disabled');
	const op = await tx.adminOperation.findUniqueOrThrow({ where: { id: operationId } });
	const expectedKey = category === 'DINOZ' ? 'present' : category === 'PROGRESS' ? 'stage' : 'quantity';
	function project(input: EvidenceProjection) {
		const entries = Object.entries(input);
		const value: unknown = entries[0]?.[1];
		if (
			entries.length !== 1 ||
			entries[0][0] !== expectedKey ||
			(expectedKey === 'present'
				? typeof value !== 'boolean'
				: typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
		) {
			throw new Error('Invalid audit projection');
		}
		return { [expectedKey]: value as number | boolean };
	}
	if (
		op.state !== 'APPLIED' ||
		op.executorId !== actor.id ||
		!op.approverId ||
		op.approverId === op.proposerId ||
		op.approverId === actor.id ||
		!op.authorizationRef ||
		!op.receiptRef ||
		op.action !== 'QA_AUDIT_' + category
	) {
		throw new Error('Missing authorized QA evidence');
	}
	return tx.adminAuditEvent.create({
		data: {
			actorId: actor.id,
			actorRole: actor.role,
			category,
			event: 'APPLIED',
			result: 'APPLIED',
			target: op.resource,
			caseId: op.caseId,
			operationId: op.id,
			reason: op.reason,
			authorizationRef: op.authorizationRef,
			receiptRef: op.receiptRef,
			before: project(before),
			after: project(after)
		}
	});
}

export function createStaffCases(access: StaffAccess) {
	async function readCase(token: string | undefined, caseId: string) {
		return access.withSession(token, async (tx, actor) => {
			if (!(await staffCan(tx, actor, 'CASE_READ', caseId))) return null;
			return tx.supportCase.findUnique({
				where: { id: caseId },
				select: { id: true, severity: true, state: true, revision: true, appealOfId: true }
			});
		});
	}

	async function readAudit(token: string | undefined, caseId: string) {
		return access.withSession(token, async (tx, actor) => {
			if (!(await staffCan(tx, actor, 'CASE_AUDIT_READ', caseId))) return null;
			return tx.adminAuditEvent.findMany({
				where: actor.role === 'STAFF_OPERATOR' ? { caseId, category: 'SUPPORT' } : { caseId },
				orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
				take: 50,
				select: {
					id: true,
					category: true,
					event: true,
					result: true,
					createdAt: true,
					operationId: true,
					receiptRef: true
				}
			});
		});
	}

	async function propose(token: string | undefined, caseId: string, idempotencyKey: string) {
		return access.withSession(token, async (tx, actor) => {
			const supportCase = await lockCase(tx, caseId);
			if (!supportCase || !(await staffCan(tx, actor, 'CASE_REVIEW_PROPOSE', caseId))) return null;
			const key = { proposerId: actor.id, action: REVIEW, idempotencyKey };
			const existing = await tx.adminOperation.findUnique({ where: { proposerId_action_idempotencyKey: key } });
			const hash = requestHash(caseId, supportCase.revision);
			if (existing)
				return existing.caseId === caseId && (existing.requestHash === hash || existing.state === 'APPLIED')
					? { id: existing.id, state: existing.state }
					: null;
			if (supportCase.state !== 'OPEN') return null;
			const created = await tx.adminOperation.create({
				data: { ...key, caseId, resource: caseId, requestHash: hash, reason: 'REVIEW_REQUESTED' }
			});
			await appendCaseAudit(tx, actor, created, 'PROPOSED');
			return { id: created.id, state: created.state };
		});
	}

	async function challenge(token: string | undefined, operationId: string, phase: ReviewPhase) {
		return access.withSession(token, async (tx, actor, session) => {
			const found = await lockOperation(tx, operationId);
			const time = await access.clock(tx);
			if (
				!found ||
				time >= session.expiresAt ||
				found.op.requestHash !== requestHash(found.supportCase.id, found.supportCase.revision) ||
				!eligible(found.op, actor, phase) ||
				!(await staffCan(tx, actor, scopedPhase(phase), found.op.caseId))
			)
				return null;
			const handle = opaqueStaffToken();
			await tx.staffChallenge.create({
				data: {
					tokenHash: staffDigest('challenge', handle),
					staffId: actor.id,
					factorId: session.factorId,
					sessionHash: session.tokenHash,
					purpose: 'REAUTH',
					generation: actor.generation,
					operationId,
					action: phase,
					resource: found.op.resource,
					requestHash: found.op.requestHash,
					createdAt: time,
					expiresAt: new Date(Math.min(time.getTime() + STAFF_REAUTH_MS, session.expiresAt.getTime()))
				}
			});
			return { handle };
		});
	}

	function matches(
		proof: {
			staffId: string;
			factorId: string | null;
			sessionHash: string | null;
			generation: bigint;
			purpose: string;
			operationId: string | null;
			action: string | null;
			resource: string | null;
			requestHash: string | null;
		},
		actor: StaffIdentity,
		session: { tokenHash: string; factorId: string },
		op: AdminOperation,
		phase: ReviewPhase
	) {
		return (
			proof.purpose === 'REAUTH' &&
			proof.staffId === actor.id &&
			proof.factorId === session.factorId &&
			proof.sessionHash === session.tokenHash &&
			proof.generation === actor.generation &&
			proof.operationId === op.id &&
			proof.action === phase &&
			proof.resource === op.resource &&
			proof.requestHash === op.requestHash
		);
	}

	async function verify(
		token: string | undefined,
		operationId: string,
		phase: ReviewPhase,
		handle: string,
		code: string,
		origin: string
	) {
		const tokenHash = staffTokenHash('challenge', handle);
		if (!tokenHash) return null;
		return access.withSession(
			token,
			async (tx, actor, session) => {
				const found = await lockOperation(tx, operationId);
				const proof = await tx.staffChallenge.findUnique({ where: { tokenHash } });
				const time = await access.clock(tx);
				if (
					!found ||
					!proof ||
					time >= session.expiresAt ||
					!matches(proof, actor, session, found.op, phase) ||
					!isLiveFlow(proof, time) ||
					found.op.requestHash !== requestHash(found.supportCase.id, found.supportCase.revision) ||
					!eligible(found.op, actor, phase) ||
					!(await staffCan(tx, actor, scopedPhase(phase), found.op.caseId))
				)
					return null;
				if (proof.verifiedAt) return null;
				if (!(await access.useTotp(tx, session.factor, code, time))) return null;
				await tx.staffChallenge.update({ where: { id: proof.id }, data: { verifiedAt: time } });
				await tx.adminAuditEvent.create({
					data: {
						actorId: actor.id,
						actorRole: actor.role,
						category: 'SECURITY',
						event: 'REAUTH_' + proof.id,
						target: found.op.resource,
						caseId: found.op.caseId,
						operationId,
						result: 'VERIFIED'
					}
				});
				return true;
			},
			{ purpose: 'reauth', origin }
		);
	}

	async function apply(token: string | undefined, operationId: string, phase: ReviewPhase, handle: string) {
		const tokenHash = staffTokenHash('challenge', handle);
		if (!tokenHash) return null;
		return access.withSession(token, async (tx, actor, session) => {
			const found = await lockOperation(tx, operationId);
			const proof = await tx.staffChallenge.findUnique({ where: { tokenHash } });
			const time = await access.clock(tx);
			if (
				!found ||
				!proof ||
				!proof.verifiedAt ||
				time >= session.expiresAt ||
				!matches(proof, actor, session, found.op, phase) ||
				!(await staffCan(tx, actor, scopedPhase(phase), found.op.caseId))
			)
				return null;
			const { op, supportCase } = found;
			if (proof.consumedAt) {
				if (phase === 'EXECUTE' && op.state === 'APPLIED' && op.executorId === actor.id)
					return { state: op.state, receipt: op.receiptRef };
				if (phase === 'APPROVE' && op.approverId === actor.id) return { state: op.state };
				return null;
			}
			if (
				!isLiveFlow(proof, time) ||
				!eligible(op, actor, phase) ||
				supportCase.state !== 'OPEN' ||
				op.requestHash !== requestHash(supportCase.id, supportCase.revision)
			)
				return null;

			const state = phase === 'APPROVE' ? 'APPROVED' : 'APPLIED';
			if (phase === 'EXECUTE') {
				// Keep approval and authority stable until commit without waiting on a competing actor.
				await tx.$queryRaw`SELECT "id" FROM "StaffIdentity" WHERE "id" = ${op.approverId}::uuid FOR SHARE NOWAIT`;
				const approver = await tx.staffIdentity.findUnique({ where: { id: op.approverId! } });
				// Approvals are tied to the approver generation that existed when they confirmed.
				if (
					!approver ||
					approver.state !== 'ACTIVE' ||
					op.authorizationRef !== staffDigest('approval', op.id, approver.id, String(approver.generation)) ||
					!(await staffCan(tx, approver, 'CASE_REVIEW_APPROVE', supportCase.id))
				)
					return null;
				await tx.supportCase.update({
					where: { id: supportCase.id },
					data: { state: 'IN_REVIEW', revision: { increment: 1 } }
				});
			}
			const updated = await tx.adminOperation.update({
				where: { id: op.id },
				data:
					phase === 'APPROVE'
						? {
								state,
								approverId: actor.id,
								authorizationRef: staffDigest('approval', op.id, actor.id, String(actor.generation))
							}
						: { state, executorId: actor.id, receiptRef: randomUUID() }
			});
			await tx.staffChallenge.update({ where: { id: proof.id }, data: { consumedAt: time } });
			await appendCaseAudit(tx, actor, updated, state);
			return { state, receipt: updated.receiptRef };
		});
	}

	return { readCase, readAudit, propose, challenge, verify, apply };
}
