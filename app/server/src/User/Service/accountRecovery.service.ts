import bcrypt from 'bcrypt';

import { AccountCredentialPurpose, Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { SALT_ROUNDS } from '../Controller/createUser.controller.js';
import { isAccountCredentialUsable } from './accountCredentialPolicy.service.js';
import { ensureAccountIdentity, lockAccount, withActiveAccountSession } from './accountSession.service.js';
import { accountTokenHash, issueAccountToken } from './accountToken.service.js';

type Purpose = 'verify-email' | 'recover-access';
export const mailLanguages = ['ES', 'EN', 'FR', 'DE'] as const;
type AccountMessage = { to: string; purpose: Purpose; token: string };
export type AccountMail = (message: AccountMessage & { language?: (typeof mailLanguages)[number] }) => Promise<void>;

const purposeMap = {
	'verify-email': { key: AccountCredentialPurpose.VERIFY_EMAIL, lifetime: 24 * 60 * 60 * 1000 },
	'recover-access': { key: AccountCredentialPurpose.RECOVER_ACCESS, lifetime: 30 * 60 * 1000 }
};

async function issueCredential(
	tx: Prisma.TransactionClient,
	userId: string,
	epoch: bigint,
	to: string,
	purpose: Purpose
): Promise<AccountMessage> {
	const { token, tokenHash } = issueAccountToken(purpose);
	const now = Date.now();
	const { key, lifetime } = purposeMap[purpose];
	await tx.accountCredential.create({
		data: {
			userId,
			epoch,
			purpose: key,
			tokenHash,
			destination: to,
			issuedAt: new Date(now),
			expiresAt: new Date(now + lifetime)
		}
	});
	return { token, to, purpose };
}

export async function requestEmailVerification(
	session: string | undefined,
	email: string,
	password: string
): Promise<AccountMessage | null> {
	return withActiveAccountSession(session, async (tx, user) => {
		if (!(await bcrypt.compare(password, user.password))) return null;
		const identity = await ensureAccountIdentity(tx, user.id);
		return issueCredential(tx, user.id, identity.epoch, email, 'verify-email');
	});
}

export async function requestPasswordRecovery(name: string): Promise<AccountMessage | null> {
	const candidate = await prisma.user.findUnique({ where: { name }, select: { id: true } });
	if (!candidate) return null;
	return prisma.$transaction(async tx => {
		if (!(await lockAccount(tx, candidate.id))) return null;
		const identity = await tx.accountIdentity.findUnique({
			where: { userId: candidate.id },
			include: { user: { select: { name: true, bannedUntil: true } } }
		});
		if (
			!identity?.verifiedEmail ||
			!identity.verifiedAt ||
			identity.user.name !== name ||
			(identity.user.bannedUntil && identity.user.bannedUntil > new Date())
		)
			return null;
		return issueCredential(tx, identity.userId, identity.epoch, identity.verifiedEmail, 'recover-access');
	});
}

async function consume(
	tx: Prisma.TransactionClient,
	tokenHash: string,
	userId: string,
	epoch: bigint,
	purpose: Purpose
) {
	const item = await tx.accountCredential.findUnique({ where: { tokenHash } });
	const now = new Date();
	const key = purposeMap[purpose].key;
	if (
		!item ||
		item.purpose !== key ||
		!isAccountCredentialUsable(
			{
				...item,
				purpose,
				issuedAt: item.issuedAt.getTime(),
				expiresAt: item.expiresAt.getTime(),
				consumedAt: item.consumedAt?.getTime() ?? null,
				revokedAt: item.revokedAt?.getTime() ?? null
			},
			{ userId, epoch, purpose },
			now.getTime()
		)
	)
		return null;
	const updated = await tx.accountCredential.updateMany({
		where: { tokenHash, consumedAt: null, revokedAt: null, expiresAt: { gt: now } },
		data: { consumedAt: now }
	});
	return updated.count === 1 ? item : null;
}

export async function verifyAccountEmail(session: string | undefined, token: string): Promise<boolean> {
	const tokenHash = accountTokenHash(token, 'verify-email');
	if (!tokenHash) return false;
	return Boolean(
		await withActiveAccountSession(session, async (tx, user) => {
			const identity = await tx.accountIdentity.findUniqueOrThrow({ where: { userId: user.id } });
			const item = await consume(tx, tokenHash, user.id, identity.epoch, 'verify-email');
			if (!item) return false;
			await tx.accountIdentity.update({
				where: { userId: user.id },
				data: { verifiedEmail: item.destination, verifiedAt: new Date() }
			});
			await tx.accountCredential.updateMany({
				where: { userId: user.id, consumedAt: null, revokedAt: null },
				data: { revokedAt: new Date() }
			});
			return true;
		})
	);
}

export async function recoverAccountPassword(token: string, password: string): Promise<boolean> {
	const tokenHash = accountTokenHash(token, 'recover-access');
	if (!tokenHash) return false;
	const candidate = await prisma.accountCredential.findUnique({
		where: { tokenHash },
		select: { userId: true }
	});
	if (!candidate) return false;
	const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
	return prisma.$transaction(async tx => {
		if (!(await lockAccount(tx, candidate.userId))) return false;
		const identity = await tx.accountIdentity.findUnique({
			where: { userId: candidate.userId },
			include: { user: { select: { bannedUntil: true } } }
		});
		if (
			!identity?.verifiedEmail ||
			!identity.verifiedAt ||
			(identity.user.bannedUntil && identity.user.bannedUntil > new Date())
		)
			return false;
		const item = await consume(tx, tokenHash, candidate.userId, identity.epoch, 'recover-access');
		if (!item) return false;
		await tx.user.update({ where: { id: candidate.userId }, data: { password: passwordHash } });
		return true;
	});
}
