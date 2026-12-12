import { createHash, randomBytes } from 'node:crypto';

export type AccountTokenPurpose = 'session' | 'verify-email' | 'recover-access' | 'beta-request' | 'beta-admission';

function digest(token: string, purpose: AccountTokenPurpose): string {
	return createHash('sha256').update(purpose).update('\0').update(token).digest('hex');
}

export function issueAccountToken(purpose: AccountTokenPurpose) {
	const token = randomBytes(32).toString('base64url');
	return { token, tokenHash: digest(token, purpose) };
}

export function accountTokenHash(token: string, purpose: AccountTokenPurpose): string | null {
	return /^[A-Za-z0-9_-]{43}$/.test(token) ? digest(token, purpose) : null;
}
