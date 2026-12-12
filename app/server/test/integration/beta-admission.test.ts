import { randomBytes, randomUUID } from 'node:crypto';

import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import bcrypt from 'bcrypt';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { StaffRole } from '../../../prisma/index.js';
import { type AdmissionQaPolicy, BETA_CAMPAIGN } from '../../src/Admission/admission.js';
import { FOUNDER_GEM_SCOPE } from '../../src/Admission/operations.js';
import { ACCESS_TOKEN_COOKIE } from '../../src/config/cookie.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import type { StaffQaPolicy } from '../../src/Staff/access.js';
import { createStaffKeyring, opaqueStaffToken, staffDigest, totpAt } from '../../src/Staff/crypto.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';

const origin = 'http://127.0.0.1:15175';
const apps: FastifyInstance[] = [];
let now = new Date('2034-01-01T00:00:00Z');
let failing: string | undefined;
const letters = ['ES', 'FR', 'EN', 'DE'] as const;
const password = opaqueStaffToken();
const mail: { to: string; purpose: 'beta-admission'; token: string }[] = [];
const clock = async () => now;
const ring = createStaffKeyring('admission-test', 'qa', new Map([['qa', randomBytes(32)]]));
const staffQa: StaffQaPolicy = {
	origin,
	keyring: ring,
	issuer: 'DinoLegado QA',
	attemptKey: randomBytes(32),
	enrollmentMs: 180_000,
	recoveryMs: 240_000,
	testClock: clock
};
const admissionQa: AdmissionQaPolicy = {
	origin,
	attemptKey: randomBytes(32),
	limits: { windowMs: 60_000, identity: 5, origin: 30, volume: 40 },
	testClock: clock,
	mail: async message => {
		mail.push(message);
	},
	testAfterProvision: name => {
		if (name === failing) throw Error('Synthetic failure after provisioning');
	}
};
const tick = (seconds = 30) => {
	now = new Date(now.getTime() + seconds * 1000);
};
type Actor = { login: string; seed: Buffer; token: Record<string, string> };
type Change =
	| { kind: 'configure'; revision: number; open: boolean; capacity: number; documentSetId: string }
	| { kind: 'historical' | 'founderGem'; revision: number; userId: string };

let app: FastifyInstance;
let replica: FastifyInstance;
let owner: Actor;
let admin: Actor;
let caseId: string;
let documentSetId: string;

async function boot() {
	const instance = await buildServer({ startBackgroundJobs: false, staffQa, admissionQa });
	await instance.ready();
	apps.push(instance);
	return instance;
}

function send(instance: FastifyInstance, path: string, payload?: object, cookies?: Record<string, string>) {
	return instance.inject({
		method: payload ? 'POST' : 'GET',
		url: '/api/' + path,
		payload,
		cookies,
		headers: { origin }
	});
}

function otp(seed: Buffer) {
	return totpAt(seed, BigInt(Math.floor(now.getTime() / 30_000)));
}

async function loginActor(actor: Actor) {
	const response = await send(app, 'staff/login', { login: actor.login, password, code: otp(actor.seed) });
	expect(response.statusCode).toBe(200);
	const token = response.cookies.find(cookie => cookie.name === 'staff_qa_session')?.value;
	expect(Boolean(token)).toBe(true);
	actor.token = { staff_qa_session: token! };
}

async function staff(role: StaffRole, scopes: string[]) {
	const login = 'qa-' + randomUUID();
	const id = randomUUID();
	const seed = randomBytes(20);
	const staff = await prisma.staffIdentity.create({
		data: { login, role, state: 'ACTIVE', passwordHash: await bcrypt.hash(password, 4) }
	});
	await prisma.staffTotpFactor.create({
		data: {
			id,
			staffId: staff.id,
			state: 'ACTIVE',
			...ring.seal({ id, staffId: staff.id }, seed),
			createdAt: new Date(now.getTime() - 60_000),
			confirmedAt: new Date(now.getTime() - 30_000),
			expiresAt: new Date(now.getTime() + 60_000),
			lastAcceptedStep: BigInt(Math.floor(now.getTime() / 30_000)) - 1n
		}
	});
	await prisma.staffPermissionScope.createMany({
		data: scopes.map(capability => ({
			staffId: staff.id,
			capability,
			scopeKind: 'BETA_ADMISSION',
			scopeKey: BETA_CAMPAIGN
		}))
	});
	const actor = { login, seed, token: {} };
	await loginActor(actor);
	return { actor, id: staff.id };
}

async function documents(version: string) {
	return prisma.betaAdmissionDocumentSet.create({
		data: {
			termsVersion: 'QA-T-' + version,
			privacyVersion: 'QA-P-' + version,
			betaVersion: 'QA-B-' + version,
			sha256: staffDigest('qa-materials', version),
			materials: Object.fromEntries(
				letters.map(lang => [
					lang,
					{
						terms: 'QA terms ' + lang,
						privacy: 'QA privacy ' + lang,
						beta: 'QA BETA-N1 ' + lang
					}
				])
			)
		}
	});
}

beforeAll(async () => {
	app = await boot();
	replica = await boot();
	await prisma.betaAdmissionCampaign.create({ data: { id: BETA_CAMPAIGN, capacity: 15 } });
	documentSetId = (await documents('1')).id;
	owner = (await staff('STAFF_OWNER', ['ADMISSION_READ', 'ADMISSION_APPROVE'])).actor;
	const applicant = await staff('STAFF_ADMIN', ['ADMISSION_READ', 'ADMISSION_PROPOSE', 'ADMISSION_EXECUTE']);
	admin = applicant.actor;
	caseId = (
		await prisma.supportCase.create({
			data: {
				openedById: applicant.id,
				severity: 'P1',
				state: 'OPEN',
				summary: 'Synthetic admission',
				subjectRef: BETA_CAMPAIGN
			}
		})
	).id;
});

afterAll(async () => {
	for (const instance of apps) await instance.close();
});

async function config(open: boolean, capacity: number, version = documentSetId): Promise<Change> {
	const campaign = await prisma.betaAdmissionCampaign.findUniqueOrThrow({ where: { id: BETA_CAMPAIGN } });
	return { kind: 'configure', revision: campaign.revision, open, capacity, documentSetId: version };
}

async function prove(id: string, actor: Actor, phase: 'APPROVE' | 'EXECUTE', change: Change) {
	const route = 'staff/admission/' + id;
	const prepared = await send(app, route + '/challenge', { phase, change }, actor.token);
	expect(prepared.statusCode).toBe(200);
	const handle = prepared.json<{ handle: string }>().handle;
	tick();
	const verified = await send(
		replica,
		route + '/verify',
		{ phase, change, handle, code: otp(actor.seed) },
		actor.token
	);
	expect(verified.statusCode).toBe(200);
	return { phase, change, handle };
}

async function changeCampaign(change: Change, expected = 200) {
	const proposed = await send(
		app,
		'staff/admission/propose',
		{
			caseId,
			reason: 'Synthetic admission case',
			idempotencyKey: randomUUID(),
			change
		},
		admin.token
	);
	expect(proposed.statusCode).toBe(200);
	const id = proposed.json<{ id: string }>().id;
	const approval = await prove(id, owner, 'APPROVE', change);
	expect((await send(app, 'staff/admission/' + id + '/apply', approval, owner.token)).statusCode).toBe(200);
	const execution = await prove(id, admin, 'EXECUTE', change);
	expect((await send(replica, 'staff/admission/' + id + '/apply', execution, admin.token)).statusCode).toBe(expected);
	return { id, execution };
}

function form(email = 'qa-' + randomUUID() + '@example.invalid') {
	return {
		name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12),
		password,
		email,
		gameRulesVersion: GAME_RULES_VERSION,
		documentSetId,
		language: 'ES',
		acceptTerms: true,
		acceptPrivacy: true,
		acceptBeta: true,
		acceptRules: true
	};
}

async function mailFor(email: string, count = 1) {
	await expect.poll(() => mail.filter(m => m.to === email).length).toBe(count);
	const message = mail.filter(m => m.to === email).at(-1)!;
	expect(message.purpose).toBe('beta-admission');
	return message.token;
}

async function pending(input = form()) {
	const expectedMessages = mail.filter(message => message.to === input.email).length + 1;
	const result = await send(app, 'admission/request', input);
	expect(result.statusCode).toBe(202);
	return {
		input,
		token: await mailFor(input.email, expectedMessages),
		handle: result.json<{ handle: string }>().handle
	};
}

describe('simplified beta admission in isolated QA', () => {
	it('opens only after separate verified staff authority and retains a historical participant and one final seat', async () => {
		const closed = await send(app, 'users/registration-status');
		expect(closed.json()).toEqual({ open: false });
		expect((await send(app, 'admission/request', form())).statusCode).toBe(403);
		const open = await config(true, 2);
		const unauthed = await send(app, 'staff/admission/propose', {
			caseId,
			idempotencyKey: randomUUID(),
			reason: 'QA',
			change: open
		});
		expect(unauthed.statusCode).toBe(403);
		const proposed = await send(
			app,
			'staff/admission/propose',
			{
				caseId,
				idempotencyKey: randomUUID(),
				reason: 'QA',
				change: open
			},
			admin.token
		);
		expect(proposed.statusCode).toBe(200);
		const id = proposed.json<{ id: string }>().id;
		expect(
			(await send(app, 'staff/admission/' + id + '/challenge', { phase: 'APPROVE', change: open }, admin.token))
				.statusCode
		).toBe(403);
		const approval = await prove(id, owner, 'APPROVE', open);
		expect(
			(
				await send(
					app,
					'staff/admission/' + id + '/apply',
					{ ...approval, change: { ...open, capacity: 3 } },
					owner.token
				)
			).statusCode
		).toBe(403);
		expect((await send(app, 'staff/admission/' + id + '/apply', approval, owner.token)).statusCode).toBe(200);
		const execution = await prove(id, admin, 'EXECUTE', open);
		const first = await send(app, 'staff/admission/' + id + '/apply', execution, admin.token);
		const replay = await send(replica, 'staff/admission/' + id + '/apply', execution, admin.token);
		expect(first.statusCode).toBe(200);
		expect(replay.json()).toEqual(first.json());

		const legacy = await createTestUser({ name: form().name });
		const wallet = async () => prisma.userWallet.findMany({ where: { userId: legacy.id }, orderBy: { type: 'asc' } });
		const before = await wallet();
		await changeCampaign({ kind: 'historical', revision: 1, userId: legacy.id });
		expect(await wallet()).toEqual(before);
		expect(await prisma.accountIdentity.count({ where: { userId: legacy.id } })).toBe(0);

		for (const language of letters) {
			const docs = await send(replica, 'admission/documents?language=' + language);
			expect(docs.statusCode).toBe(200);
			expect(docs.json().beta).toBe('QA BETA-N1 ' + language);
		}
		expect((await send(app, 'admission/request', { ...form(), acceptPrivacy: false })).statusCode).toBe(400);
		const [a, b] = await Promise.all([pending(), pending()]);
		expect(await prisma.betaAdmissionReceipt.count()).toBe(1);
		expect(await prisma.user.count({ where: { name: { in: [a.input.name, b.input.name] } } })).toBe(0);
		const race = await Promise.all([
			send(app, 'admission/confirm', { token: a.token }),
			send(replica, 'admission/confirm', { token: b.token })
		]);
		expect(race.map(r => r.statusCode).sort()).toEqual([200, 403]);
		const winner = race[0].statusCode === 200 ? a : b;
		expect(await prisma.betaAdmissionReceipt.count()).toBe(2);
		const receipt = await prisma.betaAdmissionReceipt.findFirstOrThrow({ where: { requestId: { not: null } } });
		expect(receipt.documentSetId).toBe(documentSetId);
		expect(receipt.language).toBe('ES');
		expect(receipt.acceptedAt).toBeInstanceOf(Date);
		const official = await prisma.user.findUniqueOrThrow({
			where: { name: winner.input.name },
			include: { wallets: true, accountIdentity: true }
		});
		expect(official.wallets.length).toBe(2);
		expect(Boolean(official.accountIdentity?.verifiedAt)).toBe(true);
		expect((await send(replica, 'admission/confirm', { token: winner.token })).json()).toEqual({ confirmed: true });
		expect(await prisma.accountSession.count({ where: { userId: official.id } })).toBe(0);
		expect((await send(app, 'admission/request', form())).statusCode).toBe(403);
		await changeCampaign(await config(true, 1), 403);
		const audit = await prisma.adminAuditEvent.findFirstOrThrow({
			where: { operationId: id, event: 'ADMISSION_APPLIED' }
		});
		expect(audit.before).toMatchObject({ open: false, capacity: 15 });
		expect(audit.after).toMatchObject({ open: true, capacity: 2 });
		expect(Boolean(audit.receiptRef && audit.authorizationRef)).toBe(true);
	});

	it('invalidates old requests on audited close/reopen and rechecks document versions without touching the censo', async () => {
		await changeCampaign(await config(true, 6));
		const issued = await pending();
		const count = await prisma.betaAdmissionReceipt.count();
		await changeCampaign(await config(false, 6));
		expect((await send(replica, 'admission/confirm', { token: issued.token })).statusCode).toBe(403);
		const next = await documents('2');
		await changeCampaign(await config(true, 6, next.id));
		expect((await send(replica, 'admission/confirm', { token: issued.token })).statusCode).toBe(403);
		expect((await send(app, 'admission/request', form())).statusCode).toBe(403);
		expect(await prisma.betaAdmissionReceipt.count()).toBe(count);
		documentSetId = next.id;
		expect((await send(app, 'users/registration-status')).json()).toEqual({ open: true });
		await expect(prisma.betaAdmissionReceipt.deleteMany({ where: { requestId: { not: null } } })).rejects.toThrow();
	});

	it('reissues without extending 24 hours, rejects expiry and rolls back a provisioned account before consuming its seat', async () => {
		const issued = await pending();
		const before = await prisma.betaAdmissionRequest.findFirstOrThrow({ where: { name: issued.input.name } });
		tick(30);
		expect((await send(app, 'admission/reissue', { handle: issued.handle })).statusCode).toBe(202);
		const reissued = await mailFor(issued.input.email, 2);
		expect((await send(replica, 'admission/confirm', { token: issued.token })).statusCode).toBe(403);
		const same = await prisma.betaAdmissionRequest.findUniqueOrThrow({ where: { id: before.id } });
		expect(same.expiresAt).toEqual(before.expiresAt);
		expect(same.expiresAt.getTime() - same.issuedAt.getTime()).toBe(24 * 60 * 60 * 1000);
		now = new Date(before.expiresAt);
		expect((await send(replica, 'admission/confirm', { token: reissued })).statusCode).toBe(403);
		const fresh = await pending({ ...form(), email: issued.input.email });
		const count = await prisma.betaAdmissionReceipt.count();
		failing = fresh.input.name;
		try {
			expect((await send(app, 'admission/confirm', { token: fresh.token })).statusCode).toBe(503);
			expect(await prisma.user.count({ where: { name: fresh.input.name } })).toBe(0);
			expect(await prisma.betaAdmissionReceipt.count()).toBe(count);
		} finally {
			failing = undefined;
		}
		const restarted = await boot();
		expect((await send(restarted, 'admission/confirm', { token: fresh.token })).statusCode).toBe(200);
		expect(await prisma.betaAdmissionReceipt.count()).toBe(count + 1);
	});

	it('applies synthetic issuance limits across instances without exposing global email uniqueness', async () => {
		const email = form().email;
		const previous = admissionQa.limits.identity;
		admissionQa.limits.identity = 2;
		try {
			await pending(form(email));
			expect((await send(replica, 'admission/request', form(email))).statusCode).toBe(202);
			expect((await send(app, 'admission/request', form(email))).statusCode).toBe(429);
			expect((await send(app, 'users/registration-status')).json()).toEqual({ open: true });
		} finally {
			admissionQa.limits.identity = previous;
		}
	});

	it('awards a permanent Founder Gem once to a beta participant with separate scoped approval', async () => {
		tick();
		await loginActor(admin);
		await loginActor(owner);
		const recipient = await createTestUser({ name: form().name });
		const outsider = await createTestUser({ name: form().name });
		await changeCampaign(await config(true, 15));
		const campaign = await prisma.betaAdmissionCampaign.findUniqueOrThrow({ where: { id: BETA_CAMPAIGN } });
		await changeCampaign({ kind: 'historical', revision: campaign.revision, userId: recipient.id });
		const current = await prisma.betaAdmissionCampaign.findUniqueOrThrow({ where: { id: BETA_CAMPAIGN } });
		const change: Change = { kind: 'founderGem', revision: current.revision, userId: recipient.id };
		const proposal = { change, caseId, reason: 'Verified synthetic participant', idempotencyKey: randomUUID() };
		expect((await send(app, 'staff/admission/propose', proposal, admin.token)).statusCode).toBe(403);
		for (const [actor, capabilities] of [
			[admin, ['ADMISSION_PROPOSE', 'ADMISSION_EXECUTE']],
			[owner, ['ADMISSION_APPROVE']]
		] as const) {
			const staff = await prisma.staffIdentity.findUniqueOrThrow({ where: { login: actor.login } });
			await prisma.staffPermissionScope.createMany({
				data: capabilities.map(capability => ({
					staffId: staff.id,
					capability,
					scopeKind: 'BETA_ADMISSION',
					scopeKey: FOUNDER_GEM_SCOPE
				}))
			});
		}
		expect((await send(app, 'staff/admission/propose', proposal, admin.token)).statusCode).toBe(403);
		tick();
		await loginActor(admin);
		await loginActor(owner);

		await changeCampaign({ ...change, userId: outsider.id }, 403);
		const candidate = await send(app, 'staff/admission/propose', proposal, admin.token);
		expect(candidate.statusCode).toBe(200);
		const id = candidate.json<{ id: string }>().id;
		const route = 'staff/admission/' + id;
		const approval = await prove(id, owner, 'APPROVE', change);
		expect((await send(app, route + '/apply', approval, owner.token)).statusCode).toBe(200);
		const execution = await prove(id, admin, 'EXECUTE', change);
		const [first, repeated] = await Promise.all([
			send(app, route + '/apply', execution, admin.token),
			send(replica, route + '/apply', execution, admin.token)
		]);
		expect([first.statusCode, repeated.statusCode]).toEqual([200, 200]);
		expect(repeated.json()).toEqual(first.json());
		await changeCampaign(change, 403);
		const count = () => prisma.userRewards.count({ where: { rewardId: Reward.FOUNDER_GEM } });
		expect(await count()).toBe(1);
		expect(await prisma.betaAdmissionCampaign.findUniqueOrThrow({ where: { id: BETA_CAMPAIGN } })).toEqual(current);
		const audit = await prisma.adminAuditEvent.findMany({ where: { event: 'ADMISSION_FOUNDER_GEM_GRANTED' } });
		expect(audit).toHaveLength(1);
		expect(audit[0]?.after).toMatchObject({ accountId: recipient.id, rewardId: Reward.FOUNDER_GEM, granted: true });
		expect(audit[0]?.receiptRef).toBe(first.json().receipt);

		const login = await send(app, 'users/login', { name: recipient.name, password: TEST_USER_PASSWORD });
		expect(login.statusCode).toBe(200);
		const session = login.cookies.find(cookie => cookie.name === ACCESS_TOKEN_COOKIE)!.value;
		const cookies = { [ACCESS_TOKEN_COOKIE]: session };
		expect((await send(replica, 'users/me/profile', undefined, cookies)).json().rewards).toContain(Reward.FOUNDER_GEM);
		expect((await send(app, 'users/me/reset', { password: TEST_USER_PASSWORD }, cookies)).statusCode).toBe(200);
		expect(await count()).toBe(1);
	});

	it('holds the private campaign at seven accounts even when the final seat is contested', async () => {
		tick();
		await loginActor(admin);
		await loginActor(owner);
		await changeCampaign(await config(true, 7));
		const existing = await prisma.betaAdmissionReceipt.count({ where: { campaignId: BETA_CAMPAIGN } });
		expect(existing).toBeLessThan(7);

		for (let index = existing; index < 6; index++) {
			const signup = await pending();
			expect((await send(app, 'admission/confirm', { token: signup.token })).statusCode).toBe(200);
		}

		const competing = [await pending(), await pending()];
		const results = await Promise.all(
			competing.map((signup, index) => send(index === 0 ? app : replica, 'admission/confirm', { token: signup.token }))
		);
		expect(results.map(result => result.statusCode).sort()).toEqual([200, 403]);
		const winner = competing[results.findIndex(result => result.statusCode === 200)]!;
		expect((await send(replica, 'admission/confirm', { token: winner.token })).json()).toEqual({ confirmed: true });
		expect(await prisma.betaAdmissionReceipt.count({ where: { campaignId: BETA_CAMPAIGN } })).toBe(7);
		expect(await prisma.user.count({ where: { name: { in: competing.map(signup => signup.input.name) } } })).toBe(1);
		expect((await send(app, 'users/registration-status')).json()).toEqual({ open: false });
	});
});
