import { Prisma, Role } from '../../../../prisma/index.js';
import { ACCESS_TOKEN_MAX_AGE_SECONDS } from '../../config/cookie.js';
import { prisma } from '../../prisma.js';
import { accountSessionActivity, startAccountSession } from './accountSessionPolicy.service.js';
import { accountTokenHash, issueAccountToken } from './accountToken.service.js';

const IDLE_MS = 24 * 60 * 60 * 1000;
const ABSOLUTE_MS = ACCESS_TOKEN_MAX_AGE_SECONDS * 1000;
const sessionSelect = {
	id: true,
	name: true,
	password: true,
	bannedUntil: true,
	gameRulesAcceptedVersion: true
} satisfies Prisma.UserSelect;

export async function lockAccount(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
	const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
	return rows.length === 1;
}

// The caller holds the User row lock, or is creating that User in this transaction.
export function ensureAccountIdentity(tx: Prisma.TransactionClient, userId: string) {
	return tx.accountIdentity.upsert({ where: { userId }, create: { userId }, update: {} });
}

export async function createAccountSessionTx(tx: Prisma.TransactionClient, userId: string): Promise<string> {
	const identity = await ensureAccountIdentity(tx, userId);
	const { token, tokenHash } = issueAccountToken('session');
	const time = startAccountSession(Date.now(), { absoluteMs: ABSOLUTE_MS, idleMs: IDLE_MS });
	await tx.accountSession.create({
		data: {
			userId,
			tokenHash,
			epoch: identity.epoch,
			issuedAt: new Date(time.issuedAt),
			lastSeenAt: new Date(time.lastSeenAt),
			absoluteExpiresAt: new Date(time.absoluteExpiresAt),
			idleExpiresAt: new Date(time.idleExpiresAt)
		}
	});
	return token;
}

export function loginAccountSession(userId: string, verifiedHash: string): Promise<string | null> {
	return prisma.$transaction(async tx => {
		if (!(await lockAccount(tx, userId))) return null;
		const user = await tx.user.findUnique({ where: { id: userId }, select: sessionSelect });
		if (!user || user.password !== verifiedHash || (user.bannedUntil && user.bannedUntil > new Date())) return null;
		return createAccountSessionTx(tx, userId);
	});
}

type SessionAccount = Prisma.UserGetPayload<{ select: typeof sessionSelect }>;

export async function withActiveAccountSession<T>(
	token: string | undefined,
	action: (tx: Prisma.TransactionClient, user: SessionAccount, tokenHash: string) => Promise<T> | T
): Promise<T | null> {
	const tokenHash = token ? accountTokenHash(token, 'session') : null;
	if (!tokenHash) return null;
	const candidate = await prisma.accountSession.findUnique({ where: { tokenHash }, select: { userId: true } });
	if (!candidate) return null;
	return prisma.$transaction(async tx => {
		if (!(await lockAccount(tx, candidate.userId))) return null;
		const session = await tx.accountSession.findUnique({
			where: { tokenHash },
			include: { identity: { include: { user: { select: sessionSelect } } } }
		});
		if (!session || session.userId !== candidate.userId) return null;
		const user = session.identity.user;
		const now = Date.now();
		const activity = accountSessionActivity(
			{
				userId: session.userId,
				epoch: session.epoch,
				issuedAt: session.issuedAt.getTime(),
				lastSeenAt: session.lastSeenAt.getTime(),
				absoluteExpiresAt: session.absoluteExpiresAt.getTime(),
				idleExpiresAt: session.idleExpiresAt.getTime(),
				revokedAt: session.revokedAt?.getTime() ?? null
			},
			{ id: user.id, epoch: session.identity.epoch, bannedUntil: user.bannedUntil?.getTime() ?? null },
			now,
			IDLE_MS
		);
		if (!activity) return null;
		await tx.accountSession.update({
			where: { tokenHash },
			data: { lastSeenAt: new Date(activity.lastSeenAt), idleExpiresAt: new Date(activity.idleExpiresAt) }
		});
		return action(tx, user, tokenHash);
	});
}

export function resolveOrdinarySession(token: string | undefined) {
	return withActiveAccountSession(token, (_tx, user) => ({
		id: user.id,
		name: user.name,
		role: Role.PLAYER,
		gameRulesAcceptedVersion: user.gameRulesAcceptedVersion
	}));
}

export function revokeAccountSession(token: string | undefined, all = false) {
	return withActiveAccountSession(token, async (tx, user, tokenHash) => {
		if (all) {
			await tx.accountIdentity.update({ where: { userId: user.id }, data: { epoch: { increment: 1 } } });
		} else {
			await tx.accountSession.update({ where: { tokenHash }, data: { revokedAt: new Date() } });
		}
		return true;
	});
}
