export type AccountSessionTiming = {
	issuedAt: number;
	lastSeenAt: number;
	absoluteExpiresAt: number;
	idleExpiresAt: number;
};

export type AccountSessionState = AccountSessionTiming & {
	userId: string;
	epoch: bigint;
	revokedAt: number | null;
};

type EffectiveAccount = {
	id: string;
	epoch: bigint;
	bannedUntil: number | null;
};

export function startAccountSession(
	now: number,
	{ absoluteMs, idleMs }: { absoluteMs: number; idleMs: number }
): AccountSessionTiming {
	if (!validTime(now) || !validDuration(absoluteMs) || !validDuration(idleMs)) {
		throw new RangeError('Invalid session timing');
	}
	const absoluteExpiresAt = now + absoluteMs;
	if (!validTime(absoluteExpiresAt)) {
		throw new RangeError('Invalid session expiration');
	}
	return {
		issuedAt: now,
		lastSeenAt: now,
		absoluteExpiresAt,
		idleExpiresAt: now + Math.min(absoluteMs, idleMs)
	};
}

export function accountSessionActivity(
	session: AccountSessionState,
	account: EffectiveAccount | null,
	now: number,
	idleMs: number
): Pick<AccountSessionTiming, 'lastSeenAt' | 'idleExpiresAt'> | null {
	if (
		!account ||
		session.userId !== account.id ||
		session.epoch !== account.epoch ||
		session.revokedAt !== null ||
		!validTime(now) ||
		!validDuration(idleMs) ||
		!validTime(session.issuedAt) ||
		!validTime(session.lastSeenAt) ||
		!validTime(session.absoluteExpiresAt) ||
		!validTime(session.idleExpiresAt) ||
		session.issuedAt > session.lastSeenAt ||
		session.lastSeenAt > now ||
		session.idleExpiresAt > session.absoluteExpiresAt ||
		now >= session.absoluteExpiresAt ||
		now >= session.idleExpiresAt ||
		(account.bannedUntil !== null && (!validTime(account.bannedUntil) || account.bannedUntil > now))
	) {
		return null;
	}
	return {
		lastSeenAt: now,
		idleExpiresAt: Math.min(session.absoluteExpiresAt, now + idleMs)
	};
}

function validTime(value: number): boolean {
	return Number.isSafeInteger(value) && value >= 0;
}

function validDuration(value: number): boolean {
	return Number.isSafeInteger(value) && value > 0;
}
