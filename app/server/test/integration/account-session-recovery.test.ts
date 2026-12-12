import { randomUUID } from 'node:crypto';

import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import bcrypt from 'bcrypt';
import { afterEach, describe, expect, it } from 'vitest';

import { ACCESS_TOKEN_COOKIE } from '../../src/config/cookie.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { provisionUserTx } from '../../src/User/Service/provisionUserTx.service.js';

type App = Awaited<ReturnType<typeof buildServer>>;
type Mail = { to: string; purpose: 'verify-email' | 'recover-access'; token: string };
const apps: App[] = [];
const password = 'synthetic-before';
const nextPassword = 'synthetic-after';

async function account() {
	const name = 'QA' + randomUUID().replaceAll('-', '').slice(0, 10);
	const passwordHash = await bcrypt.hash(password, 4);
	return prisma.$transaction(tx => provisionUserTx(tx, { name, passwordHash, gameRulesVersion: GAME_RULES_VERSION }));
}

async function start(mail: Mail[] = []) {
	const app = await buildServer({
		startBackgroundJobs: false,
		accountMail: async message => {
			mail.push(message);
		}
	});
	apps.push(app);
	return app;
}

afterEach(async () => {
	while (apps.length) await apps.pop()?.close();
});

async function login(app: App, name: string, secret = password) {
	const result = await app.inject({ method: 'POST', url: '/api/users/login', payload: { name, password: secret } });
	expect(result.statusCode).toBe(200);
	const token = result.cookies.find(cookie => cookie.name === 'access_token')?.value;
	expect(Boolean(token)).toBe(true);
	return token!;
}

function rules(app: App, token: string) {
	return app.inject({
		method: 'POST',
		url: '/api/users/me/rules/accept',
		cookies: { access_token: token },
		payload: { version: GAME_RULES_VERSION }
	});
}

function logout(app: App, token: string, all = false) {
	return app.inject({
		method: 'DELETE',
		url: '/api/users/logout' + (all ? '/all' : ''),
		cookies: { access_token: token }
	});
}

describe('persistent ordinary identity on PostgreSQL', () => {
	it('keeps one historical account and denies former JWTs and administrative authority', async () => {
		const user = await account();
		expect(await prisma.accountIdentity.count({ where: { userId: user.id } })).toBe(0);
		await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
		const app = await start();
		await app.ready();
		const oldJwt = app.jwt.sign({
			id: user.id,
			name: user.name,
			role: 'ADMIN',
			gameRulesAcceptedVersion: GAME_RULES_VERSION
		});
		expect((await rules(app, oldJwt)).statusCode).toBe(401);
		const token = await login(app, user.name);
		expect((await rules(app, token)).statusCode).toBe(200);
		const guard = await app.inject({ url: '/api/admin/maintenance', cookies: { access_token: token } });
		expect(guard.statusCode).toBe(403);
		expect(await prisma.accountIdentity.count({ where: { userId: user.id } })).toBe(1);
		expect(await prisma.user.findUnique({ where: { id: user.id }, select: { role: true } })).toEqual({ role: 'ADMIN' });
	});

	it('keeps concurrent sessions separate and retains individual and global revocation across server instances', async () => {
		const user = await account();
		const app = await start();
		const [first, second] = await Promise.all([login(app, user.name), login(app, user.name)]);
		expect(new Set([first, second]).size).toBe(2);
		expect((await logout(app, first)).statusCode).toBe(200);
		expect((await rules(app, first)).statusCode).toBe(401);
		expect((await rules(app, second)).statusCode).toBe(200);
		const third = await login(app, user.name);
		expect((await logout(app, second, true)).statusCode).toBe(200);
		apps.pop();
		await app.close();
		const restarted = await start();
		for (const token of [first, second, third]) expect((await rules(restarted, token)).statusCode).toBe(401);
		expect((await rules(restarted, await login(restarted, user.name))).statusCode).toBe(200);
	});

	it('expires idle and absolute windows and does not renew the absolute deadline when accepting rules', async () => {
		const app = await start();
		const user = await account();
		const token = await login(app, user.name);
		const active = await prisma.accountSession.findFirstOrThrow({ where: { userId: user.id } });
		expect(active.absoluteExpiresAt.getTime() - active.issuedAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
		expect(active.idleExpiresAt.getTime() - active.issuedAt.getTime()).toBe(24 * 60 * 60 * 1000);
		const accepted = await rules(app, token);
		expect(accepted.statusCode).toBe(200);
		expect(accepted.cookies.some(cookie => cookie.name === ACCESS_TOKEN_COOKIE)).toBe(false);
		expect(
			(await prisma.accountSession.findUniqueOrThrow({ where: { tokenHash: active.tokenHash } })).absoluteExpiresAt
		).toEqual(active.absoluteExpiresAt);
		await prisma.accountSession.update({
			where: { tokenHash: active.tokenHash },
			data: { issuedAt: new Date(0), lastSeenAt: new Date(0), idleExpiresAt: new Date(1) }
		});
		expect((await rules(app, token)).statusCode).toBe(401);
		const other = await login(app, user.name);
		await prisma.accountSession.updateMany({
			where: { userId: user.id },
			data: {
				issuedAt: new Date(0),
				lastSeenAt: new Date(0),
				idleExpiresAt: new Date(1),
				absoluteExpiresAt: new Date(1)
			}
		});
		expect((await rules(app, other)).statusCode).toBe(401);
	});

	it('revokes on password, suspension and role changes; rollback cannot revoke by itself', async () => {
		const app = await start();
		const user = await account();
		const first = await login(app, user.name);
		await expect(
			prisma.$transaction(async tx => {
				await tx.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
				throw new Error('Synthetic rollback');
			})
		).rejects.toThrow('Synthetic rollback');
		expect((await rules(app, first)).statusCode).toBe(200);
		const changed = await app.inject({
			method: 'PATCH',
			url: '/api/users/me/password',
			cookies: { access_token: first },
			payload: { oldPassword: password, newPassword: nextPassword, confirmPassword: nextPassword }
		});
		expect(changed.statusCode).toBe(204);
		expect((await rules(app, first)).statusCode).toBe(401);
		const second = await login(app, user.name, nextPassword);
		await prisma.user.update({ where: { id: user.id }, data: { bannedUntil: new Date(Date.now() + 3600000) } });
		expect((await rules(app, second)).statusCode).toBe(401);
		await prisma.user.update({ where: { id: user.id }, data: { bannedUntil: null } });
		expect((await rules(app, second)).statusCode).toBe(401);
		const third = await login(app, user.name, nextPassword);
		await prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } });
		expect((await rules(app, third)).statusCode).toBe(401);
	});

	it('verifies only the owner and consumes one recovery, without logging in or preserving earlier sessions', async () => {
		const messages: Mail[] = [];
		const app = await start(messages);
		const owner = await account();
		const stranger = await account();
		const [session, foreign] = await Promise.all([login(app, owner.name), login(app, stranger.name)]);
		const recoveryRequest = (name: string) =>
			app.inject({ method: 'POST', url: '/api/users/access-recovery/request', payload: { name } });
		const unknown = await recoveryRequest('UnknownSynthetic');
		const unverified = await recoveryRequest(owner.name);
		expect(unknown.statusCode).toBe(202);
		expect(unverified.body).toBe(unknown.body);
		const request = await app.inject({
			method: 'POST',
			url: '/api/users/me/email/request',
			cookies: { access_token: session },
			payload: { email: 'owner@example.invalid', password }
		});
		expect(request.statusCode).toBe(202);
		expect(messages.map(message => message.purpose)).toEqual(['verify-email']);
		const verification = messages[0].token;
		const confirm = (token: string, code: string) =>
			app.inject({
				method: 'POST',
				url: '/api/users/me/email/confirm',
				cookies: { access_token: token },
				payload: { token: code }
			});
		const recover = (token: string) =>
			app.inject({
				method: 'POST',
				url: '/api/users/access-recovery/confirm',
				payload: { token, password: nextPassword }
			});
		expect((await confirm(foreign, verification)).statusCode).toBe(400);
		expect((await recover(verification)).statusCode).toBe(400);
		expect((await confirm(session, verification)).statusCode).toBe(200);
		expect((await confirm(session, verification)).statusCode).toBe(400);
		const verified = await recoveryRequest(owner.name);
		expect(verified.body).toBe(unknown.body);
		await expect.poll(() => messages.length).toBe(2);
		const expiring = await prisma.accountCredential.findFirstOrThrow({
			where: { userId: owner.id, purpose: 'RECOVER_ACCESS' }
		});
		expect(expiring.expiresAt.getTime() - expiring.issuedAt.getTime()).toBe(30 * 60 * 1000);
		await prisma.accountCredential.update({
			where: { tokenHash: expiring.tokenHash },
			data: { issuedAt: new Date(0), expiresAt: new Date(1) }
		});
		expect((await recover(messages[1].token)).statusCode).toBe(400);
		await recoveryRequest(owner.name);
		await expect.poll(() => messages.length).toBe(3);
		const token = messages[2].token;
		const results = await Promise.all([recover(token), recover(token)]);
		expect(results.map(value => value.statusCode).sort()).toEqual([204, 400]);
		expect(results.some(value => value.cookies.some(cookie => cookie.name === ACCESS_TOKEN_COOKIE))).toBe(false);
		expect((await rules(app, session)).statusCode).toBe(401);
		expect((await rules(app, foreign)).statusCode).toBe(200);
		expect((await rules(app, await login(app, owner.name, nextPassword))).statusCode).toBe(200);
	});
});
