import { randomBytes, randomUUID } from 'node:crypto';

import bcrypt from 'bcrypt';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { StaffAuditCategory, StaffRole } from '../../../prisma/index.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { type StaffQaPolicy } from '../../src/Staff/access.js';
import { appendPatrimonyEvidence } from '../../src/Staff/cases.js';
import { createStaffKeyring, opaqueStaffToken, staffDigest, totpAt } from '../../src/Staff/crypto.js';

const ORIGIN = 'http://127.0.0.1:15175';
const appList: FastifyInstance[] = [];
let time = new Date('2033-01-01T00:00:00Z');
const issuer = 'DinoLegado QA';
const keys = new Map([['qa', randomBytes(32)]]);
const keyring = createStaffKeyring('test-staff', 'qa', keys);
const policy: StaffQaPolicy = {
	origin: ORIGIN,
	issuer,
	enrollmentMs: 120_000,
	recoveryMs: 240_000,
	keyring,
	attemptKey: randomBytes(32),
	testClock: async () => time
};
const password = opaqueStaffToken();
let passwordHash: string;
let primary: FastifyInstance;
let secondary: FastifyInstance;

async function start(override: Partial<StaffQaPolicy> = {}) {
	const app = await buildServer({ startBackgroundJobs: false, staffQa: { ...policy, ...override } });
	await app.ready();
	appList.push(app);
	return app;
}

beforeAll(async () => {
	passwordHash = await bcrypt.hash(password, 4);
	primary = await start();
	secondary = await start();
});

afterAll(async () => {
	for (const instance of appList) await instance.close();
});

function tick(seconds = 30) {
	time = new Date(time.getTime() + seconds * 1000);
}

function current(seed: Uint8Array) {
	return totpAt(seed, BigInt(Math.floor(time.getTime() / 30_000)));
}

function send(app: FastifyInstance, pathname: string, payload?: object, cookies?: Record<string, string>) {
	return app.inject({
		method: payload ? 'POST' : 'GET',
		url: '/api/staff' + pathname,
		headers: { origin: ORIGIN },
		cookies,
		payload
	});
}

function cookie(response: Awaited<ReturnType<typeof send>>, name: string) {
	const value = response.cookies.find(item => item.name === name)?.value;
	if (!value) throw new Error('Expected isolated staff cookie');
	return { [name]: value };
}

function decodeBase32(text: string) {
	let buffer = 0;
	let bits = 0;
	const bytes: number[] = [];
	for (const letter of text) {
		buffer = (buffer << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter);
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			bytes.push((buffer >>> bits) & 255);
		}
	}
	return Buffer.from(bytes);
}

async function identity(role: StaffRole = 'STAFF_ADMIN') {
	const login = 'qa-' + randomUUID();
	const staff = await prisma.staffIdentity.create({ data: { login, role, passwordHash } });
	const authority = opaqueStaffToken();
	await prisma.staffChallenge.create({
		data: {
			staffId: staff.id,
			purpose: 'ENROLLMENT',
			generation: staff.generation,
			tokenHash: staffDigest('challenge', authority),
			createdAt: time,
			expiresAt: new Date(time.getTime() + policy.enrollmentMs),
			verifiedAt: time
		}
	});
	return { staff, login, authority };
}

async function enroll(role: StaffRole = 'STAFF_ADMIN') {
	const user = await identity(role);
	const started = await send(primary, '/enrollment/start', { login: user.login, password, authority: user.authority });
	expect(started.statusCode).toBe(200);
	const flow = cookie(started, 'staff_qa_flow');
	const setup = await send(primary, '/enrollment/factor', {}, flow);
	expect(setup.statusCode).toBe(200);
	expect(setup.headers['cache-control']).toBe('private, no-store');
	const uri = new URL(setup.json<{ uri: string }>().uri);
	expect(uri.protocol).toBe('otpauth:');
	expect(uri.searchParams.get('digits')).toBe('6');
	expect(uri.searchParams.get('period')).toBe('30');
	const seed = decodeBase32(uri.searchParams.get('secret')!);
	const confirmation = await send(secondary, '/enrollment/confirm', { code: current(seed) }, flow);
	expect(confirmation.statusCode).toBe(200);
	expect(confirmation.cookies.some(item => item.name === 'staff_qa_session')).toBe(false);
	return { ...user, flow, seed, codes: confirmation.json<{ codes: string[] }>().codes };
}

async function signedIn(user: { login: string; seed: Uint8Array }, app = primary) {
	const response = await send(app, '/login', { login: user.login, password, code: current(user.seed) });
	expect(response.statusCode).toBe(200);
	return cookie(response, 'staff_qa_session');
}

async function scope(staffId: string, caseId: string, ...capabilities: string[]) {
	await prisma.staffPermissionScope.createMany({
		data: capabilities.map(capability => ({
			staffId,
			capability,
			scopeKind: 'CASE',
			scopeKey: caseId
		}))
	});
}

describe('R3-2.2-R2 isolated staff authority', () => {
	it('confirms an encrypted factor and consumes a login step across two instances and restart', async () => {
		const user = await enroll();
		const same = () => ({ login: user.login, password, code: current(user.seed) });
		expect((await send(primary, '/login', same())).statusCode).toBe(401);
		const encrypted = await prisma.staffTotpFactor.findFirstOrThrow({ where: { staffId: user.staff.id } });
		expect(Boolean(encrypted.ciphertext && encrypted.tag && encrypted.wrappedKey && encrypted.lastAcceptedStep)).toBe(
			true
		);
		expect(Buffer.from(encrypted.ciphertext!).equals(user.seed)).toBe(false);
		expect((await send(primary, '/enrollment/confirm', { code: current(user.seed) }, user.flow)).statusCode).toBe(403);
		tick();
		const results = await Promise.all([send(primary, '/login', same()), send(secondary, '/login', same())]);
		expect(results.map(item => item.statusCode).sort()).toEqual([200, 401]);
		const currentSession = cookie(
			results.find(item => item.statusCode === 200)!,
			'staff_qa_session'
		);
		const restarted = await start();
		expect((await send(restarted, '/login', same())).statusCode).toBe(401);
		expect((await send(restarted, '/me', undefined, currentSession)).statusCode).toBe(200);
		expect((await restarted.inject({ url: '/api/admin/maintenance', cookies: currentSession })).statusCode).toBe(401);
		expect((await send(restarted, '/me', undefined, { access_token: opaqueStaffToken() })).statusCode).toBe(403);
		expect((await send(restarted, '/logout-all', {}, currentSession)).statusCode).toBe(204);
		expect((await send(secondary, '/me', undefined, currentSession)).statusCode).toBe(403);
	});

	it('keeps staff unavailable without explicit QA wiring, a valid origin and factor key', async () => {
		const closed = await buildServer({ startBackgroundJobs: false });
		try {
			expect((await send(closed, '/availability')).statusCode).toBe(404);
		} finally {
			await closed.close();
		}
		const user = await enroll();
		tick();
		const session = await signedIn(user);
		const conflict = await start({
			keyring: createStaffKeyring('test-staff', 'other', new Map([['other', randomBytes(32)]]))
		});
		expect((await send(conflict, '/me', undefined, session)).statusCode).toBe(503);
		const invalidOrigin = await primary.inject({
			method: 'POST',
			url: '/api/staff/logout-all',
			headers: { origin: 'http://127.0.0.1:19152' },
			cookies: session,
			payload: {}
		});
		expect(invalidOrigin.statusCode).toBe(403);
		expect((await send(primary, '/me', undefined, session)).statusCode).toBe(200);
	});

	it('bounds failed attempts, idle time, and absolute lifetime using the same clock', async () => {
		const user = await enroll();
		tick();
		for (let i = 0; i < 5; i++) {
			expect(
				(
					await send(i % 2 ? primary : secondary, '/login', {
						login: user.login,
						password: 'incorrect',
						code: current(user.seed)
					})
				).statusCode
			).toBe(401);
		}
		expect((await send(primary, '/login', { login: user.login, password, code: current(user.seed) })).statusCode).toBe(
			401
		);
		tick(15 * 60);
		const idle = await signedIn(user);
		tick(15 * 60);
		expect((await send(primary, '/me', undefined, idle)).statusCode).toBe(403);
		const live = await signedIn(user);
		for (let i = 0; i < 39; i++) {
			tick(12 * 60);
			expect((await send(primary, '/me', undefined, live)).statusCode).toBe(200);
		}
		tick(12 * 60);
		expect((await send(primary, '/me', undefined, live)).statusCode).toBe(403);
	});

	it('allows just one recovery and requires reenrollment and fresh login', async () => {
		const user = await enroll();
		expect(user.codes.length).toBe(10);
		tick();
		const original = await signedIn(user);
		const first = cookie(await send(primary, '/recovery/start', { login: user.login, password }), 'staff_qa_flow');
		const second = cookie(await send(secondary, '/recovery/start', { login: user.login, password }), 'staff_qa_flow');
		const outcomes = await Promise.all(
			[first, second].map((flow, i) =>
				send(i ? primary : secondary, '/recovery/confirm', { code: user.codes[0] }, flow)
			)
		);
		expect(outcomes.map(item => item.statusCode).sort()).toEqual([200, 403]);
		const flow = outcomes[0].statusCode === 200 ? first : second;
		expect((await send(primary, '/me', undefined, original)).statusCode).toBe(403);
		expect((await send(primary, '/me', undefined, flow)).statusCode).toBe(403);
		expect(await prisma.staffRecoveryCode.count({ where: { staffId: user.staff.id, usedAt: { not: null } } })).toBe(1);
		const setup = await send(primary, '/enrollment/factor', {}, flow);
		expect(setup.statusCode).toBe(200);
		const seed = decodeBase32(new URL(setup.json<{ uri: string }>().uri).searchParams.get('secret')!);
		const confirm = await send(primary, '/enrollment/confirm', { code: current(seed) }, flow);
		expect(confirm.statusCode).toBe(200);
		expect(confirm.cookies.some(item => item.name === 'staff_qa_session')).toBe(false);
		tick();
		await signedIn({ login: user.login, seed });
	});

	it('reauthenticates only the bound case action and keeps approval, execution and evidence separate', async () => {
		const owner = await enroll('STAFF_OWNER');
		const admin = await enroll('STAFF_ADMIN');
		const moderator = await enroll('STAFF_MODERATOR');
		const operator = await enroll('STAFF_OPERATOR');
		const supportCase = await prisma.supportCase.create({
			data: {
				openedById: admin.staff.id,
				assignedToId: moderator.staff.id,
				severity: 'P1',
				state: 'OPEN',
				summary: 'QA'
			}
		});
		await scope(owner.staff.id, supportCase.id, 'CASE_READ', 'CASE_REVIEW_APPROVE', 'CASE_AUDIT_READ');
		await scope(
			admin.staff.id,
			supportCase.id,
			'CASE_READ',
			'CASE_REVIEW_PROPOSE',
			'CASE_REVIEW_EXECUTE',
			'CASE_AUDIT_READ'
		);
		await scope(moderator.staff.id, supportCase.id, 'CASE_READ', 'CASE_REVIEW_PROPOSE', 'CASE_REVIEW_APPROVE');
		await scope(operator.staff.id, supportCase.id, 'CASE_READ', 'CASE_AUDIT_READ', 'CASE_REVIEW_APPROVE');
		const appeal = await prisma.supportCase.create({
			data: {
				openedById: admin.staff.id,
				assignedToId: moderator.staff.id,
				appealOfId: supportCase.id,
				severity: 'P1',
				state: 'OPEN',
				summary: 'QA appeal'
			}
		});
		await scope(moderator.staff.id, appeal.id, 'CASE_REVIEW_PROPOSE');
		tick();
		const [ownerSession, adminSession, modSession, opsSession] = await Promise.all(
			[owner, admin, moderator, operator].map(user => signedIn(user))
		);
		const path = '/cases/' + supportCase.id;
		expect((await send(primary, path, undefined, modSession)).statusCode).toBe(200);
		expect(
			(await send(primary, '/cases/' + appeal.id + '/review', { idempotencyKey: randomUUID() }, modSession)).statusCode
		).toBe(403);
		expect((await send(primary, path, undefined, opsSession)).statusCode).toBe(403);
		expect((await send(primary, '/cases/' + randomUUID(), undefined, adminSession)).statusCode).toBe(403);
		expect((await send(primary, '/recovery/start', { login: owner.login, password })).statusCode).toBe(403);
		const proposed = await send(primary, path + '/review', { idempotencyKey: randomUUID() }, adminSession);
		expect(proposed.statusCode).toBe(200);
		const id = proposed.json<{ id: string }>().id;
		const operation = '/operations/' + id;
		const approve = { phase: 'APPROVE' };
		const execute = { phase: 'EXECUTE' };
		expect((await send(primary, operation + '/challenge', approve, adminSession)).statusCode).toBe(403);
		expect((await send(primary, operation + '/challenge', approve, opsSession)).statusCode).toBe(403);
		const prepared = await send(primary, operation + '/challenge', approve, ownerSession);
		expect(prepared.statusCode).toBe(200);
		const proof = { ...approve, handle: prepared.json<{ handle: string }>().handle };
		expect(
			(await send(primary, operation + '/verify', { ...proof, code: current(owner.seed) }, ownerSession)).statusCode
		).toBe(403);
		tick();
		expect(
			(await send(secondary, operation + '/verify', { ...proof, code: current(owner.seed) }, ownerSession)).statusCode
		).toBe(200);
		expect((await send(primary, operation + '/apply', proof, ownerSession)).statusCode).toBe(200);
		const expiring = await send(primary, operation + '/challenge', execute, adminSession);
		expect(expiring.statusCode).toBe(200);
		tick(300);
		expect(
			(
				await send(
					primary,
					operation + '/verify',
					{
						...execute,
						handle: expiring.json<{ handle: string }>().handle,
						code: current(admin.seed)
					},
					adminSession
				)
			).statusCode
		).toBe(403);
		const challenged = await send(primary, operation + '/challenge', execute, adminSession);
		expect(challenged.statusCode).toBe(200);
		const execution = { ...execute, handle: challenged.json<{ handle: string }>().handle };
		expect((await send(primary, operation + '/apply', execution, adminSession)).statusCode).toBe(403);
		expect(
			(await send(primary, operation + '/verify', { ...execution, code: current(admin.seed) }, adminSession)).statusCode
		).toBe(200);
		expect((await send(primary, operation + '/apply', execution, adminSession)).statusCode).toBe(200);
		expect((await send(secondary, operation + '/apply', execution, adminSession)).statusCode).toBe(200);
		expect(await prisma.adminAuditEvent.count({ where: { operationId: id, event: 'APPLIED' } })).toBe(1);
		expect((await prisma.supportCase.findUniqueOrThrow({ where: { id: supportCase.id } })).state).toBe('IN_REVIEW');

		for (const category of ['GOLD', 'ITEMS', 'DINOZ', 'PROGRESS'] as const) {
			await prisma.$transaction(async tx => {
				const op = await tx.adminOperation.create({
					data: {
						caseId: supportCase.id,
						proposerId: admin.staff.id,
						approverId: owner.staff.id,
						executorId: admin.staff.id,
						action: 'QA_AUDIT_' + category,
						resource: supportCase.id,
						requestHash: staffDigest('qa', category),
						idempotencyKey: randomUUID(),
						reason: 'QA_EVIDENCE',
						authorizationRef: randomUUID(),
						receiptRef: randomUUID(),
						state: 'APPLIED'
					}
				});
				const value =
					category === 'DINOZ' ? { present: true } : category === 'PROGRESS' ? { stage: 1 } : { quantity: 1 };
				await appendPatrimonyEvidence(tx, admin.staff, op.id, category, value, value);
			});
		}
		const persisted = await prisma.adminAuditEvent.findMany({
			where: {
				caseId: supportCase.id,
				category: { in: ['GOLD', 'ITEMS', 'DINOZ', 'PROGRESS'] as StaffAuditCategory[] }
			}
		});
		expect(persisted.length).toBe(4);
		expect(persisted.every(row => Boolean(row.authorizationRef && row.receiptRef && row.before && row.after))).toBe(
			true
		);
		await expect(prisma.adminAuditEvent.deleteMany({ where: { id: persisted[0].id } })).rejects.toThrow();
		await prisma.staffPermissionScope.delete({
			where: {
				staffId_capability_scopeKind_scopeKey: {
					staffId: admin.staff.id,
					capability: 'CASE_READ',
					scopeKind: 'CASE',
					scopeKey: supportCase.id
				}
			}
		});
		expect((await send(primary, '/me', undefined, adminSession)).statusCode).toBe(403);
	});
});
