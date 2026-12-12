import type { AccountTokenPurpose } from './accountToken.service.js';

type CredentialPurpose = Exclude<AccountTokenPurpose, 'session'>;

export type AccountCredentialState = {
	userId: string;
	purpose: CredentialPurpose;
	epoch: bigint;
	issuedAt: number;
	expiresAt: number;
	consumedAt: number | null;
	revokedAt: number | null;
};

export function isAccountCredentialUsable(
	credential: AccountCredentialState,
	expected: { userId: string; purpose: CredentialPurpose; epoch: bigint },
	now: number
): boolean {
	return (
		credential.userId === expected.userId &&
		credential.purpose === expected.purpose &&
		credential.epoch === expected.epoch &&
		credential.consumedAt === null &&
		credential.revokedAt === null &&
		Number.isSafeInteger(now) &&
		Number.isSafeInteger(credential.issuedAt) &&
		Number.isSafeInteger(credential.expiresAt) &&
		credential.issuedAt >= 0 &&
		credential.issuedAt <= now &&
		now < credential.expiresAt
	);
}
