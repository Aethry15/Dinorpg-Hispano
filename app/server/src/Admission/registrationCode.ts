import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const REGISTRATION_CODE_LENGTH = 6;
const MAX_ATTEMPTS = 5;
const MARKER_LENGTH = 24;
const HASH_LENGTH = 64;

function digest(key: Uint8Array, handleHash: string, code: string | null) {
	return createHmac('sha256', key)
		.update(JSON.stringify(['official-registration-code-v1', handleHash, code]))
		.digest('hex');
}

function marker(key: Uint8Array, handleHash: string) {
	return digest(key, handleHash, null).slice(0, MARKER_LENGTH);
}

function codeDigest(key: Uint8Array, handleHash: string, code: string) {
	return digest(key, handleHash, code).slice(0, HASH_LENGTH - MARKER_LENGTH - 1);
}

export function registrationCode(key: Uint8Array, handleHash: string, stored: string) {
	// PostgreSQL requires 64 hexadecimal characters. An authenticated 96-bit prefix
	// distinguishes the short-code state from the legacy hashes without a schema change.
	const prefix = marker(key, handleHash);
	const attempts = Number(stored[MARKER_LENGTH]);
	return stored.length === HASH_LENGTH && stored.startsWith(prefix) && attempts >= 0 && attempts <= MAX_ATTEMPTS
		? { prefix, attempts, digest: stored.slice(MARKER_LENGTH + 1) }
		: null;
}

export function issueRegistrationCode(key: Uint8Array, handleHash: string, previousDigest?: string) {
	let token: string;
	let hash: string;
	do {
		token = randomInt(10 ** REGISTRATION_CODE_LENGTH)
			.toString()
			.padStart(REGISTRATION_CODE_LENGTH, '0');
		hash = codeDigest(key, handleHash, token);
	} while (hash === previousDigest);
	return { token, tokenHash: marker(key, handleHash) + '0' + hash };
}

export function registrationCodeAttempt(key: Uint8Array, handleHash: string, code: string, stored: string) {
	const state = registrationCode(key, handleHash, stored);
	if (!state || state.attempts >= MAX_ATTEMPTS || code.length !== REGISTRATION_CODE_LENGTH || !/^[0-9]+$/.test(code))
		return { matches: false };
	const matches = timingSafeEqual(Buffer.from(codeDigest(key, handleHash, code)), Buffer.from(state.digest));
	return matches ? { matches } : { matches, next: state.prefix + (state.attempts + 1) + state.digest };
}
