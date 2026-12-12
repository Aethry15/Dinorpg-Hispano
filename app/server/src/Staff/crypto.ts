import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const wrapIv = Buffer.alloc(8, 0xa6);
const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;
export const OTP_DIGITS = 6;

type Context = { staffId: string; id: string };
export type SealedTotp = {
	keyVersion: string | null;
	wrappedKey: Uint8Array | null;
	nonce: Uint8Array | null;
	ciphertext: Uint8Array | null;
	tag: Uint8Array | null;
};

export class StaffSecretUnavailable extends Error {}

export function createStaffKeyring(environment: string, active: string, keys: ReadonlyMap<string, Uint8Array>) {
	if (!environment || !active || !keys.has(active)) throw new StaffSecretUnavailable();
	const available = new Map(
		[...keys].map(([id, key]) => {
			if (!id || key.byteLength !== 32) throw new StaffSecretUnavailable();
			return [id, Buffer.from(key)];
		})
	);
	function aad(context: Context) {
		return Buffer.from(
			JSON.stringify([environment, 'staff-totp', 1, context.staffId, context.id, 'SHA1', OTP_DIGITS, STEP_SECONDS])
		);
	}
	return {
		seal(context: Context, seed: Uint8Array) {
			const dek = randomBytes(32);
			try {
				const nonce = randomBytes(12);
				const cipher = createCipheriv('aes-256-gcm', dek, nonce, { authTagLength: 16 });
				cipher.setAAD(aad(context));
				const ciphertext = Buffer.concat([cipher.update(seed), cipher.final()]);
				const wrap = createCipheriv('id-aes256-wrap', available.get(active)!, wrapIv);
				const wrappedKey = Buffer.concat([wrap.update(dek), wrap.final()]);
				return { keyVersion: active, nonce, ciphertext, tag: cipher.getAuthTag(), wrappedKey };
			} finally {
				dek.fill(0);
			}
		},
		open(context: Context, sealed: SealedTotp) {
			const key = sealed.keyVersion && available.get(sealed.keyVersion);
			if (!key || !sealed.wrappedKey || !sealed.nonce || !sealed.ciphertext || !sealed.tag)
				throw new StaffSecretUnavailable();
			let dek: Buffer | undefined;
			let plaintext: Buffer | undefined;
			try {
				const wrap = createDecipheriv('id-aes256-wrap', key, wrapIv);
				dek = Buffer.concat([wrap.update(sealed.wrappedKey), wrap.final()]);
				const cipher = createDecipheriv('aes-256-gcm', dek, sealed.nonce, { authTagLength: 16 });
				cipher.setAAD(aad(context));
				cipher.setAuthTag(sealed.tag);
				plaintext = cipher.update(sealed.ciphertext);
				cipher.final();
				return plaintext;
			} catch {
				plaintext?.fill(0);
				throw new StaffSecretUnavailable();
			} finally {
				dek?.fill(0);
			}
		}
	};
}

export function opaqueStaffToken() {
	return randomBytes(32).toString('base64url');
}

export function staffDigest(purpose: string, ...values: string[]) {
	return createHash('sha256')
		.update(JSON.stringify(['staff-v1', purpose, ...values]))
		.digest('hex');
}

export function staffTokenHash(purpose: 'session' | 'challenge', value: string | undefined) {
	return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? staffDigest(purpose, value) : null;
}

export function totpAt(seed: Uint8Array, step: bigint) {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(step);
	const mac = createHmac('sha1', seed).update(counter).digest();
	const offset = mac[mac.length - 1] & 15;
	return ((mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** OTP_DIGITS).toString().padStart(OTP_DIGITS, '0');
}

export function matchingTotpStep(seed: Uint8Array, code: string, time: Date) {
	if (!/^[0-9]{6}$/.test(code)) return null;
	const current = BigInt(Math.floor(time.getTime() / (STEP_SECONDS * 1000)));
	const submitted = Buffer.from(code);
	const matches = [current - 1n, current].filter(
		step => step >= 0n && timingSafeEqual(Buffer.from(totpAt(seed, step)), submitted)
	);
	return matches.length === 1 ? matches[0] : null;
}

export function encodeBase32(seed: Uint8Array) {
	let buffer = 0;
	let remaining = 0;
	let result = '';
	for (const byte of seed) {
		buffer = (buffer << 8) | byte;
		remaining += 8;
		while (remaining >= 5) {
			remaining -= 5;
			result += base32Alphabet[(buffer >>> remaining) & 31];
		}
	}
	if (remaining) result += base32Alphabet[(buffer << (5 - remaining)) & 31];
	return result;
}

export function enrollmentUri(issuer: string, login: string, seed: Uint8Array) {
	const query = new URLSearchParams({
		secret: encodeBase32(seed),
		issuer,
		algorithm: 'SHA1',
		digits: String(OTP_DIGITS),
		period: String(STEP_SECONDS)
	});
	return 'otpauth://totp/' + encodeURIComponent(issuer) + ':' + encodeURIComponent(login) + '?' + query;
}
