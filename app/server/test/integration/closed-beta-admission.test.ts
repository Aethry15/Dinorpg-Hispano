import { randomUUID } from 'node:crypto';

import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ACCESS_TOKEN_COOKIE } from '../../src/config/cookie.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';

let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
});

afterAll(async () => {
	await app?.close();
});

describe('closed beta admission', () => {
	it('reports the public registration state without exposing an account or a slot count', async () => {
		const result = await app.inject({ method: 'GET', url: '/api/users/registration-status' });
		expect(result.statusCode).toBe(200);
		expect(result.json()).toEqual({ open: false });
		expect(result.headers['cache-control']).toBe('no-store');
	});

	it('blocks concurrent uses of the old signup without creating accounts, identities or signup counters', async () => {
		const readTotals = () =>
			prisma.$transaction([
				prisma.user.count(),
				prisma.userWallet.count(),
				prisma.userItems.count(),
				prisma.userScenario.count(),
				prisma.accountIdentity.count(),
				prisma.accountSession.count(),
				prisma.accountCredential.count(),
				prisma.signupDeviceMonthCounter.count(),
				prisma.signupIpMonthCounter.count()
			]);
		const before = await readTotals();
		const names = [randomUUID(), randomUUID()].map(id => 'QA' + id.replaceAll('-', '').slice(0, 12));
		const responses = await Promise.all(
			names.map(name =>
				app.inject({
					method: 'POST',
					url: '/api/users/register',
					payload: { name, password: TEST_USER_PASSWORD, gameRulesVersion: GAME_RULES_VERSION }
				})
			)
		);
		for (const response of responses) {
			expect(response.statusCode).toBe(403);
			expect(response.json()).toEqual({ code: 'registrationClosed' });
			expect(response.cookies.some(cookie => cookie.name === ACCESS_TOKEN_COOKIE)).toBe(false);
		}
		expect(await readTotals()).toEqual(before);
		const checkName = await app.inject({ method: 'GET', url: '/api/users/check-name/' + names[0] });
		expect(checkName.statusCode).toBe(403);
		expect(checkName.json()).toEqual({ code: 'registrationClosed' });
	});

	it('keeps an existing account able to start a session without changing its starting resources', async () => {
		const existing = await createTestUser({ name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12) });
		const readWallets = () =>
			prisma.userWallet.findMany({
				where: { userId: existing.id },
				orderBy: { type: 'asc' }
			});
		const before = await readWallets();
		const login = await app.inject({
			method: 'POST',
			url: '/api/users/login',
			payload: { name: existing.name, password: TEST_USER_PASSWORD }
		});
		expect(login.statusCode).toBe(200);
		const session = login.cookies.find(cookie => cookie.name === ACCESS_TOKEN_COOKIE);
		expect(Boolean(session)).toBe(true);
		expect(await readWallets()).toEqual(before);
		const response = await app.inject({
			method: 'POST',
			url: '/api/users/me/rules/accept',
			cookies: { [ACCESS_TOKEN_COOKIE]: session!.value },
			payload: { version: GAME_RULES_VERSION }
		});
		expect(response.statusCode).toBe(200);
	});
});
