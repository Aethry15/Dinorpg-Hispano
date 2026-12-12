import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createStaffKeyring, matchingTotpStep, StaffSecretUnavailable, totpAt } from '../../src/Staff/crypto.js';

describe('TOTP and external key custody', () => {
	it('uses the six-digit truncation of the RFC SHA-1 vector', () => {
		const publicVector = Buffer.from('12345678901234567890');
		expect(totpAt(publicVector, 1n) === '287082').toBe(true);
	});

	it('accepts the current and previous clock steps and rejects future or stale codes', () => {
		const seed = Buffer.from('12345678901234567890');
		const at = new Date(60_000);
		expect(matchingTotpStep(seed, totpAt(seed, 2n), at)).toBe(2n);
		expect(matchingTotpStep(seed, totpAt(seed, 1n), at)).toBe(1n);
		expect(matchingTotpStep(seed, totpAt(seed, 3n), at)).toBeNull();
		expect(matchingTotpStep(seed, totpAt(seed, 0n), at)).toBeNull();
	});

	it('fails closed for the wrong factor, environment, key version or authentication tag', () => {
		const data = { staffId: randomUUID(), id: randomUUID() };
		const key = randomBytes(32);
		const keys = new Map([['qa', key]]);
		const first = createStaffKeyring('isolated-qa', 'qa', keys);
		const plaintext = randomBytes(20);
		const sealed = first.seal(data, plaintext);
		expect(first.open(data, sealed).equals(plaintext)).toBe(true);
		expect(Buffer.from(sealed.ciphertext).equals(plaintext)).toBe(false);
		expect(() => first.open({ ...data, id: randomUUID() }, sealed)).toThrow(StaffSecretUnavailable);
		expect(() => first.open(data, { ...sealed, tag: randomBytes(16) })).toThrow(StaffSecretUnavailable);
		const differentEnvironment = createStaffKeyring('other-qa', 'qa', keys);
		expect(() => differentEnvironment.open(data, sealed)).toThrow(StaffSecretUnavailable);
		const missingVersion = createStaffKeyring('isolated-qa', 'rotated', new Map([['rotated', randomBytes(32)]]));
		expect(() => missingVersion.open(data, sealed)).toThrow(StaffSecretUnavailable);
		plaintext.fill(0);
	});
});
