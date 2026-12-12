import { describe, expect, it } from 'vitest';

import { isAccountCredentialUsable } from '../../src/User/Service/accountCredentialPolicy.service.js';
import { accountSessionActivity, startAccountSession } from '../../src/User/Service/accountSessionPolicy.service.js';
import { accountTokenHash, issueAccountToken } from '../../src/User/Service/accountToken.service.js';

describe('identity tokens', () => {
	it('separates purposes and stores a digest instead of the issued token', () => {
		const one = issueAccountToken('recover-access');
		const two = issueAccountToken('recover-access');

		expect(one.token).not.toBe(two.token);
		expect(one.tokenHash).not.toBe(one.token);
		expect(accountTokenHash(one.token, 'recover-access')).toBe(one.tokenHash);
		expect(accountTokenHash(one.token, 'verify-email')).not.toBe(one.tokenHash);
		expect(accountTokenHash(one.token, 'session')).not.toBe(one.tokenHash);
		expect(accountTokenHash('invalid', 'recover-access')).toBeNull();
	});
});

describe('session policy', () => {
	const session = {
		...startAccountSession(100, { absoluteMs: 100, idleMs: 40 }),
		userId: 'one',
		epoch: 0n,
		revokedAt: null
	};
	const account = { id: 'one', epoch: 0n, bannedUntil: null };

	it('updates activity without extending the absolute expiration', () => {
		const activity = accountSessionActivity(session, account, 130, 100);
		expect(activity).toEqual({ lastSeenAt: 130, idleExpiresAt: 200 });
		expect(accountSessionActivity({ ...session, ...activity }, account, 200, 100)).toBeNull();
	});

	it('rejects exactly at inactivity expiry and on a clock earlier than the last activity', () => {
		expect(accountSessionActivity(session, account, 140, 40)).toBeNull();
		expect(accountSessionActivity(session, account, 99, 40)).toBeNull();
	});

	it('rejects a missing or different account, revocation and a retired account epoch', () => {
		expect(accountSessionActivity(session, null, 120, 40)).toBeNull();
		expect(accountSessionActivity(session, { ...account, id: 'two' }, 120, 40)).toBeNull();
		expect(accountSessionActivity({ ...session, revokedAt: 110 }, account, 120, 40)).toBeNull();
		expect(accountSessionActivity(session, { ...account, epoch: 1n }, 120, 40)).toBeNull();
	});

	it('rejects during suspension and stays revoked after it is lifted', () => {
		expect(accountSessionActivity(session, { ...account, bannedUntil: 123 }, 120, 40)).toBeNull();
		expect(accountSessionActivity(session, { ...account, bannedUntil: null, epoch: 1n }, 124, 40)).toBeNull();
	});

	it('rejects corrupt timing values and refuses to issue an invalid time window', () => {
		expect(accountSessionActivity({ ...session, idleExpiresAt: Number.NaN }, account, 120, 40)).toBeNull();
		expect(() => startAccountSession(0, { absoluteMs: 100, idleMs: 0 })).toThrow(RangeError);
	});
});

describe('credential policy', () => {
	const expected = { userId: 'one', purpose: 'recover-access', epoch: 0n } as const;
	const credential = { ...expected, issuedAt: 10, expiresAt: 30, consumedAt: null, revokedAt: null };

	it('requires the same owner, purpose and account epoch', () => {
		expect(isAccountCredentialUsable(credential, expected, 10)).toBe(true);
		expect(isAccountCredentialUsable(credential, { ...expected, userId: 'two' }, 10)).toBe(false);
		expect(isAccountCredentialUsable(credential, { ...expected, purpose: 'verify-email' }, 10)).toBe(false);
		expect(isAccountCredentialUsable(credential, { ...expected, epoch: 1n }, 10)).toBe(false);
	});

	it('rejects consumed, revoked, expired and not-yet-issued credentials', () => {
		expect(isAccountCredentialUsable({ ...credential, consumedAt: 11 }, expected, 12)).toBe(false);
		expect(isAccountCredentialUsable({ ...credential, revokedAt: 11 }, expected, 12)).toBe(false);
		expect(isAccountCredentialUsable(credential, expected, 30)).toBe(false);
		expect(isAccountCredentialUsable(credential, expected, 9)).toBe(false);
	});
});
