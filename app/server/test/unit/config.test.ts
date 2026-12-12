import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { config, readBoolean, readPort, readUrl, requireSecret } from '../../src/config/config.js';

vi.mock('dotenv', () => ({ config: vi.fn() }));

describe('server config', () => {
	describe('readPort', () => {
		it('uses the provided port', () => {
			expect(readPort('9000', 8081)).toBe(9000);
		});
		it('uses the fallback when the value is invalid', () => {
			expect(readPort('invalid', 8081)).toBe(8081);
		});
		it('uses the fallback when no value exists', () => {
			expect(readPort(undefined, 8081)).toBe(8081);
		});
	});
	describe('readBoolean', () => {
		it('parses true', () => {
			expect(readBoolean('true')).toBe(true);
		});
		it('parses false', () => {
			expect(readBoolean('false')).toBe(false);
		});
		it('returns false for invalid values', () => {
			expect(readBoolean('foo')).toBe(false);
		});
	});
	describe('readUrl', () => {
		it('returns the configured URL', () => {
			expect(readUrl('https://example.com', 'http://localhost').origin).toBe('https://example.com');
		});
		it('falls back when the configured URL is invalid', () => {
			expect(readUrl('not-an-url', 'http://localhost:8080').origin).toBe('http://localhost:8080');
		});
	});
	describe('requireSecret', () => {
		it('uses the development fallback', () => {
			expect(requireSecret('TEST_SECRET', undefined, false, 'development-secret')).toBe('development-secret');
		});
		it('rejects a missing production secret', () => {
			expect(() => requireSecret('TEST_SECRET', undefined, true, 'development-secret')).toThrow();
		});
		it('rejects a production secret shorter than 32 characters', () => {
			expect(() => requireSecret('TEST_SECRET', 'too-short', true, 'development-secret')).toThrow();
		});
	});
	describe('config', () => {
		it('creates a development configuration with defaults', () => {
			const result = config({
				NODE_ENV: 'development'
			});
			expect(result.env).toBe('development');
			expect(result.isProduction).toBe(false);
			expect(result.port).toBe(8081);
			expect(result.apiUrl.origin).toBe('http://localhost:8081');
			expect(result.selfUrl.origin).toBe('http://localhost:8080');
			expect(result.secrets.jwt).toBe('dev_jwt_secret');
		});

		it.each([
			{ NODE_ENV: 'test', HOST: '127.33.44.55' },
			{ NODE_ENV: 'development', HOST: '::1', API_URL: 'http://[::1]:8081/' }
		])('allows the existing fallback for loopback-only $NODE_ENV addresses', env => {
			const localDefault = config({ NODE_ENV: 'development' }).secrets.jwt;
			expect(config(env).secrets.jwt === localDefault).toBe(true);
		});

		describe.each([
			{ profile: 'production', env: { NODE_ENV: 'production' } },
			{ profile: 'a nonlocal bind', env: { NODE_ENV: 'development', HOST: '0.0.0.0' } },
			{ profile: 'a publicly declared API', env: { NODE_ENV: 'development', API_URL: 'https://api.example.test/' } },
			{ profile: 'a publicly declared app', env: { NODE_ENV: 'development', SELF_URL: 'https://game.example.test/' } }
		])('JWT configuration for $profile', ({ env }) => {
			const withSigningKey = (key?: string) => ({
				...env,
				SALT: randomBytes(32).toString('hex'),
				DINORPG_SECRET_KEY_COOKIE: randomBytes(32).toString('hex'),
				DINORPG_SECRET_KEY_JWT: key
			});

			it('rejects missing, short and known fallback keys without printing the supplied key', () => {
				const localDefault = config({ NODE_ENV: 'development' }).secrets.jwt;
				for (const invalid of [undefined, 'short-test-key', localDefault]) {
					expect(() => config(withSigningKey(invalid))).toThrow(/DINORPG_SECRET_KEY_JWT/);
					if (invalid) expect(() => config(withSigningKey(invalid))).not.toThrow(invalid);
				}
			});

			it('uses an explicitly configured key generated from 32 random bytes', () => {
				const key = randomBytes(32).toString('hex');
				expect(config(withSigningKey(key)).secrets.jwt === key).toBe(true);
			});
		});
	});
});
