import { randomBytes, randomUUID } from 'node:crypto';

import bcrypt from 'bcrypt';

import type { Prisma, StaffIdentity, StaffTotpFactor } from '../../../prisma/index.js';
import { prisma } from '../prisma.js';
import {
	type createStaffKeyring,
	enrollmentUri,
	matchingTotpStep,
	opaqueStaffToken,
	staffDigest,
	staffTokenHash
} from './crypto.js';
import { lockAttemptBudget, type StaffAttemptPurpose } from './limits.js';

const HOUR = 60 * 60 * 1000;
const ABSOLUTE_MS = 8 * HOUR;
const IDLE_MS = HOUR / 4;
export const STAFF_REAUTH_MS = 5 * 60 * 1000;

export type StaffQaPolicy = {
	origin: string;
	issuer: string;
	enrollmentMs: number;
	recoveryMs: number;
	keyring: ReturnType<typeof createStaffKeyring>;
	attemptKey: Uint8Array;
	testClock?: (tx: Prisma.TransactionClient) => Promise<Date>;
};

type Tx = Prisma.TransactionClient;
type Login = { login: string; password: string };
type Actor = Pick<StaffIdentity, 'id' | 'role'>;
type CredentialsAttempt<T> = (tx: Tx, staff: StaffIdentity, time: Date) => Promise<T | null>;

export const withoutTotpSecret = {
	keyVersion: null,
	wrappedKey: null,
	nonce: null,
	ciphertext: null,
	tag: null
};

export async function databaseStaffClock(tx: Tx): Promise<Date> {
	// The Unix epoch keeps the result independent of the database session's timezone and driver format.
	const [row] = await tx.$queryRaw<{ milliseconds: bigint }[]>`
		SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS milliseconds`;
	return new Date(Number(row.milliseconds));
}

export async function lockStaff(tx: Tx, id: string) {
	await tx.$queryRaw`SELECT "id" FROM "StaffIdentity" WHERE "id" = ${id}::uuid FOR UPDATE`;
	return tx.staffIdentity.findUnique({ where: { id } });
}

export function staffEvent(tx: Tx, actor: Actor, event: string, result: string) {
	return tx.adminAuditEvent.create({
		data: { actorId: actor.id, actorRole: actor.role, category: 'SECURITY', event, target: actor.id, result }
	});
}

export function isLiveFlow(flow: { expiresAt: Date; revokedAt: Date | null; consumedAt: Date | null }, now: Date) {
	return flow.expiresAt > now && !flow.revokedAt && !flow.consumedAt;
}

function recoveryDigest(factor: StaffTotpFactor, input: string) {
	return staffDigest('recovery-code', factor.staffId, factor.id, input);
}

export async function createStaffAccess(policy: StaffQaPolicy) {
	if (
		!policy.issuer ||
		policy.attemptKey.byteLength !== 32 ||
		![policy.enrollmentMs, policy.recoveryMs].every(ms => Number.isSafeInteger(ms) && ms > 0)
	) {
		throw new Error('Invalid QA-only staff policy');
	}
	const now = policy.testClock ?? databaseStaffClock;
	const fallbackHash = await bcrypt.hash(opaqueStaffToken(), 10);

	async function useTotp(tx: Tx, factor: StaffTotpFactor, code: string, time: Date) {
		const seed = policy.keyring.open(factor, factor);
		try {
			const step = matchingTotpStep(seed, code, time);
			if (step === null) return false;
			const update = await tx.staffTotpFactor.updateMany({
				where: {
					id: factor.id,
					state: factor.state,
					OR: [{ lastAcceptedStep: null }, { lastAcceptedStep: { lt: step } }]
				},
				data: { lastAcceptedStep: step }
			});
			return update.count === 1;
		} finally {
			seed.fill(0);
		}
	}

	async function withPassword<T>(
		input: Login,
		purpose: StaffAttemptPurpose,
		origin: string,
		action: CredentialsAttempt<T>
	) {
		const login = input.login.trim().toLowerCase();
		const candidate = await prisma.staffIdentity.findUnique({
			where: { login },
			select: { id: true, passwordHash: true }
		});
		const accepted =
			Buffer.byteLength(input.password) <= 72 &&
			(await bcrypt.compare(input.password, candidate?.passwordHash ?? fallbackHash));
		return prisma.$transaction(async tx => {
			const budget = await lockAttemptBudget(tx, policy.attemptKey, login, purpose, origin);
			const staff = candidate ? await lockStaff(tx, candidate.id) : null;
			const time = await now(tx);
			if (budget.blocked(time)) return null;
			const result =
				accepted && staff && staff.passwordHash === candidate?.passwordHash && staff.login === login
					? await action(tx, staff, time)
					: null;
			if (result === null) await budget.failure(time);
			return result;
		});
	}

	async function login(input: Login & { code: string }, origin: string) {
		return withPassword(input, 'login', origin, async (tx, staff, time) => {
			if (staff.state !== 'ACTIVE') return null;
			const factor = await tx.staffTotpFactor.findFirst({ where: { staffId: staff.id, state: 'ACTIVE' } });
			if (!factor || !(await useTotp(tx, factor, input.code, time))) return null;
			const token = opaqueStaffToken();
			await tx.staffSession.create({
				data: {
					tokenHash: staffDigest('session', token),
					staffId: staff.id,
					factorId: factor.id,
					generation: staff.generation,
					issuedAt: time,
					lastSeenAt: time,
					expiresAt: new Date(time.getTime() + ABSOLUTE_MS),
					idleExpiresAt: new Date(time.getTime() + IDLE_MS)
				}
			});
			await staffEvent(tx, staff, 'MFA_LOGIN', 'ACCEPTED');
			return { token };
		});
	}

	async function withSession<T>(
		token: string | undefined,
		action: (
			tx: Tx,
			staff: StaffIdentity,
			session: Prisma.StaffSessionGetPayload<{ include: { factor: true } }>,
			time: Date
		) => Promise<T>,
		attempt?: { purpose: StaffAttemptPurpose; origin: string }
	): Promise<T | null> {
		const tokenHash = staffTokenHash('session', token);
		if (!tokenHash) return null;
		const candidate = await prisma.staffSession.findUnique({
			where: { tokenHash },
			select: { staffId: true, staff: { select: { login: true } } }
		});
		if (!candidate) return null;
		return prisma.$transaction(async tx => {
			const budget = attempt
				? await lockAttemptBudget(tx, policy.attemptKey, candidate.staff.login, attempt.purpose, attempt.origin)
				: null;
			const staff = await lockStaff(tx, candidate.staffId);
			const session = await tx.staffSession.findUnique({ where: { tokenHash }, include: { factor: true } });
			const time = await now(tx);
			if (
				!staff ||
				staff.state !== 'ACTIVE' ||
				!session ||
				session.revokedAt ||
				session.generation !== staff.generation ||
				session.factor.state !== 'ACTIVE' ||
				time >= session.expiresAt ||
				time >= session.idleExpiresAt ||
				time < session.lastSeenAt ||
				budget?.blocked(time)
			)
				return null;
			policy.keyring.open(session.factor, session.factor).fill(0);
			await tx.staffSession.update({
				where: { tokenHash },
				data: {
					lastSeenAt: time,
					idleExpiresAt: new Date(Math.min(time.getTime() + IDLE_MS, session.expiresAt.getTime()))
				}
			});
			const result = await action(tx, staff, session, time);
			if (budget && result === null) await budget.failure(time);
			return result;
		});
	}

	async function claimEnrollment(input: Login & { authority: string }, origin: string) {
		return withPassword(input, 'enrollment', origin, async (tx, staff, time) => {
			if (staff.state !== 'ENROLLMENT') return null;
			const hash = staffTokenHash('challenge', input.authority);
			if (!hash) return null;
			const flow = await tx.staffChallenge.findUnique({ where: { tokenHash: hash } });
			if (
				!flow ||
				flow.staffId !== staff.id ||
				flow.generation !== staff.generation ||
				flow.purpose !== 'ENROLLMENT' ||
				!flow.verifiedAt ||
				flow.factorId ||
				!isLiveFlow(flow, time)
			)
				return null;
			const token = opaqueStaffToken();
			await tx.staffChallenge.update({ where: { id: flow.id }, data: { tokenHash: staffDigest('challenge', token) } });
			return { token };
		});
	}

	async function beginRecovery(input: Login, origin: string) {
		return withPassword(input, 'recovery', origin, async (tx, staff, time) => {
			if (staff.state !== 'ACTIVE' || staff.role === 'STAFF_OWNER') return null;
			const token = opaqueStaffToken();
			await tx.staffChallenge.create({
				data: {
					tokenHash: staffDigest('challenge', token),
					staffId: staff.id,
					purpose: 'RECOVERY',
					generation: staff.generation,
					createdAt: time,
					expiresAt: new Date(time.getTime() + policy.recoveryMs)
				}
			});
			return { token };
		});
	}

	async function withFlow<T>(
		token: string | undefined,
		purpose: 'enrollment' | 'recovery',
		origin: string,
		action: (
			tx: Tx,
			staff: StaffIdentity,
			flow: Prisma.StaffChallengeGetPayload<object>,
			time: Date
		) => Promise<T | null>,
		throttle = true
	) {
		const tokenHash = staffTokenHash('challenge', token);
		if (!tokenHash) return null;
		const candidate = await prisma.staffChallenge.findUnique({
			where: { tokenHash },
			select: { staffId: true, staff: { select: { login: true } } }
		});
		if (!candidate) return null;
		return prisma.$transaction(async tx => {
			const budget = throttle
				? await lockAttemptBudget(tx, policy.attemptKey, candidate.staff.login, purpose, origin)
				: null;
			const staff = await lockStaff(tx, candidate.staffId);
			const flow = await tx.staffChallenge.findUnique({ where: { tokenHash } });
			const time = await now(tx);
			if (
				!staff ||
				!flow ||
				flow.purpose === 'REAUTH' ||
				flow.generation !== staff.generation ||
				!isLiveFlow(flow, time) ||
				budget?.blocked(time)
			)
				return null;
			const result = await action(tx, staff, flow, time);
			if (budget && result === null) await budget.failure(time);
			return result;
		});
	}

	async function recover(token: string | undefined, code: string, origin: string) {
		return withFlow(token, 'recovery', origin, async (tx, staff, flow, time) => {
			if (flow.purpose !== 'RECOVERY' || staff.role === 'STAFF_OWNER') return null;
			if (flow.verifiedAt && staff.state === 'RECOVERY') return true;
			if (staff.state !== 'ACTIVE' || !/^[A-Za-z0-9_-]{22}$/.test(code)) return null;
			const factor = await tx.staffTotpFactor.findFirst({ where: { staffId: staff.id, state: 'ACTIVE' } });
			if (!factor) return null;
			const used = await tx.staffRecoveryCode.updateMany({
				where: { factorId: factor.id, digest: recoveryDigest(factor, code), usedAt: null, revokedAt: null },
				data: { usedAt: time }
			});
			if (used.count !== 1) return null;
			const current = await tx.staffIdentity.update({
				where: { id: staff.id },
				data: { state: 'RECOVERY', generation: { increment: 1 } }
			});
			await tx.staffSession.updateMany({ where: { staffId: staff.id, revokedAt: null }, data: { revokedAt: time } });
			await tx.staffRecoveryCode.updateMany({
				where: { staffId: staff.id, usedAt: null, revokedAt: null },
				data: { revokedAt: time }
			});
			await tx.staffTotpFactor.update({
				where: { id: factor.id },
				data: { ...withoutTotpSecret, state: 'REVOKED', endedAt: time }
			});
			await tx.staffChallenge.updateMany({
				where: { staffId: staff.id, id: { not: flow.id }, consumedAt: null, revokedAt: null },
				data: { revokedAt: time }
			});
			await tx.staffChallenge.update({
				where: { id: flow.id },
				data: { generation: current.generation, verifiedAt: time }
			});
			await staffEvent(tx, staff, 'RECOVERY_REENROLLMENT', 'AUTHORIZED');
			return true;
		});
	}

	function canEnroll(staff: StaffIdentity, flow: { purpose: string; verifiedAt: Date | null }) {
		return Boolean(
			flow.verifiedAt &&
			((flow.purpose === 'ENROLLMENT' && staff.state === 'ENROLLMENT') ||
				(flow.purpose === 'RECOVERY' && staff.state === 'RECOVERY' && staff.role !== 'STAFF_OWNER'))
		);
	}

	async function enrollment(token: string | undefined, origin: string) {
		return withFlow(token, 'enrollment', origin, async (tx, staff, flow, time) => {
			if (!canEnroll(staff, flow)) return null;
			await tx.staffTotpFactor.updateMany({
				where: { staffId: staff.id, state: 'PENDING' },
				data: { ...withoutTotpSecret, state: 'EXPIRED', endedAt: time }
			});
			const id = randomUUID();
			const seed = randomBytes(20);
			try {
				const factor = await tx.staffTotpFactor.create({
					data: {
						id,
						staffId: staff.id,
						...policy.keyring.seal({ id, staffId: staff.id }, seed),
						createdAt: time,
						expiresAt: new Date(Math.min(flow.expiresAt.getTime(), time.getTime() + policy.enrollmentMs))
					}
				});
				await tx.staffChallenge.update({ where: { id: flow.id }, data: { factorId: factor.id } });
				return { uri: enrollmentUri(policy.issuer, staff.login, seed) };
			} finally {
				seed.fill(0);
			}
		});
	}

	async function confirmEnrollment(token: string | undefined, code: string, origin: string) {
		return withFlow(token, 'enrollment', origin, async (tx, staff, flow, time) => {
			if (!flow.factorId || !canEnroll(staff, flow)) return null;
			const factor = await tx.staffTotpFactor.findUnique({ where: { id: flow.factorId } });
			if (!factor || factor.state !== 'PENDING' || factor.expiresAt <= time || !(await useTotp(tx, factor, code, time)))
				return null;
			await tx.staffTotpFactor.update({ where: { id: factor.id }, data: { state: 'ACTIVE', confirmedAt: time } });
			await tx.staffIdentity.update({
				where: { id: staff.id },
				data: { state: 'ACTIVE', generation: { increment: 1 } }
			});
			await tx.staffChallenge.update({ where: { id: flow.id }, data: { consumedAt: time } });
			const codes = Array.from({ length: 10 }, () => randomBytes(16).toString('base64url'));
			const batchId = randomUUID();
			await tx.staffRecoveryCode.createMany({
				data: codes.map(value => ({
					staffId: staff.id,
					factorId: factor.id,
					batchId,
					digest: recoveryDigest(factor, value),
					issuedAt: time
				}))
			});
			await staffEvent(tx, staff, 'TOTP_ENROLLED', 'CONFIRMED');
			return { codes };
		});
	}

	async function logout(token: string | undefined, all: boolean) {
		return withSession(token, async (tx, staff, session, time) => {
			if (all) await tx.staffIdentity.update({ where: { id: staff.id }, data: { generation: { increment: 1 } } });
			await tx.staffSession.updateMany({
				where: all ? { staffId: staff.id, revokedAt: null } : { tokenHash: session.tokenHash },
				data: { revokedAt: time }
			});
			await staffEvent(tx, staff, all ? 'SESSION_REVOKE_ALL' : 'SESSION_REVOKE', 'APPLIED');
			return true;
		});
	}

	return {
		login,
		withSession,
		logout,
		claimEnrollment,
		beginRecovery,
		recover,
		enrollment,
		confirmEnrollment,
		useTotp,
		clock: now
	};
}

export type StaffAccess = Awaited<ReturnType<typeof createStaffAccess>>;
