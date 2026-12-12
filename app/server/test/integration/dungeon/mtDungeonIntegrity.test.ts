import { randomUUID } from 'node:crypto';

import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { Prisma } from '../../../../prisma/index.js';
import { mtDungeonRunData } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { listMtDungeonIntegrity } from '../../../src/Dungeon/Service/mtDungeonIntegrity.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const path = '/api/admin/mt-dungeon/integrity';
const privateSeed = 'private-fixture-fight-seed';
const privateReason = 'private-operator-note';
const archive = getMtDungeonArchive();
let server: FastifyInstance;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
afterAll(async () => server.close());
beforeEach(cleanDatabase);

type User = Awaited<ReturnType<typeof createTestUser>>;
function get(user?: User, query = '') {
	return server.inject({
		method: 'GET',
		url: path + query,
		headers: user ? { cookie: createAuthCookie(server, user) } : {}
	});
}

async function fixture(dungeonId: string, owner?: User) {
	const user = owner ?? (await createTestUser({ withTutorial: false }));
	const entry = archive.definition(dungeonId).enter.place;
	const placeId = Object.values(placeListv2).find(place => place.name === entry)!.placeId;
	const leader = await createTestDinoz({
		userId: user.id,
		placeId,
		life: 43,
		experience: 19,
		fight: false,
		gather: false
	});
	const session = createMtDungeonSession(archive.configuration(dungeonId + '_0'));
	const run = await prisma.mtDungeonRun.create({
		data: {
			userId: user.id,
			leaderDinozId: leader.id,
			...mtDungeonRunData(session)
		}
	});
	return { user, leader, run };
}
type RunFixture = Awaited<ReturnType<typeof fixture>>;

async function attempt(f: RunFixture, status: string, revision: number, result?: Prisma.InputJsonValue) {
	return prisma.mtDungeonFightAttempt.create({
		data: {
			runId: f.run.id,
			mapId: f.run.mapId,
			revision,
			scenarioIndex: 0,
			pendingJson: '{}',
			monsterKeys: [],
			fightSeed: privateSeed,
			status,
			result
		}
	});
}

function receiptResult(leaderDinozId: number, mapId: string) {
	return {
		result: true,
		fighters: [],
		history: [],
		hpLost: [],
		itemsUsed: [],
		goldEarned: 0,
		xpEarned: 3,
		totalHpLost: 0,
		place: PlaceEnum.DINOVILLE,
		levelUp: false,
		dungeonReturn: { leaderDinozId, mapId }
	};
}

async function snapshot() {
	return {
		runs: await prisma.mtDungeonRun.findMany({ orderBy: { id: 'asc' } }),
		attempts: await prisma.mtDungeonFightAttempt.findMany({ orderBy: { id: 'asc' } }),
		receipts: await prisma.mtDungeonFightReceipt.findMany({ orderBy: { attemptId: 'asc' } }),
		recoveries: await prisma.mtDungeonFightRecovery.findMany({ orderBy: { runId: 'asc' } }),
		exits: await prisma.mtDungeonSuspendedExit.findMany({ orderBy: { runId: 'asc' } }),
		dinoz: await prisma.dinoz.findMany({
			orderBy: { id: 'asc' },
			include: { catches: true, items: true, status: true, missions: true }
		}),
		wallets: await prisma.userWallet.findMany({ orderBy: [{ userId: 'asc' }, { type: 'asc' }] }),
		items: await prisma.userItems.findMany({ orderBy: [{ userId: 'asc' }, { itemId: 'asc' }] }),
		progress: await prisma.mtDungeonProgress.findMany({ orderBy: [{ userId: 'asc' }, { leaderDinozId: 'asc' }] }),
		scenarios: await prisma.userScenario.findMany({ orderBy: [{ userId: 'asc' }, { scenarioKey: 'asc' }] }),
		logs: await prisma.gameLog.count()
	};
}

describe('MT integrity diagnosis', () => {
	it('denies unauthenticated users, players, moderators and administrators whose role was revoked', async () => {
		const f = await fixture('stepp');
		for (const role of ['PLAYER', 'MODERATOR'] as const) {
			const user = await createTestUser({ role });
			const response = await get(user);
			expect(response.statusCode).toBe(403);
			expect(response.body).not.toContain(f.run.id);
		}
		expect((await get()).statusCode).toBe(401);
		const admin = await createTestUser({ role: 'ADMIN' });
		await prisma.user.update({ where: { id: admin.id }, data: { role: 'PLAYER' } });
		expect((await get(admin)).statusCode).toBe(403);
		await expect(listMtDungeonIntegrity(admin.id, { scope: 'runs', limit: 25 })).rejects.toMatchObject({
			code: 'forbidden'
		});
	});

	it('paginates coherent runs without treating suspension or another independent leader as corruption', async () => {
		const admin = await createTestUser({ role: 'SUPER_ADMIN' });
		const a = await fixture('stepp');
		const b = await fixture('stepp', a.user);
		const c = await fixture('mbegin');
		const d = await fixture('katak');
		const e = await fixture('labo');
		const rows = [a, b, c, d, e].sort((left, right) => left.run.id.localeCompare(right.run.id));
		let cursor = '';
		for (const f of rows) {
			const response = await get(admin, '?limit=1' + (cursor ? '&after=' + cursor : ''));
			expect(response.statusCode, response.body).toBe(200);
			expect(response.headers['cache-control']).toBe('private, no-store');
			const result = response.json();
			expect(result.entries).toMatchObject([
				{
					runId: f.run.id,
					suspended: f.run.mapId === 'mbegin_0',
					findings: []
				}
			]);
			cursor = result.nextAfter;
		}
		expect(cursor).toBeNull();
		for (const query of ['?limit=51', '?scope=unknown', '?after=bad', '?token=unexpected']) {
			expect((await get(admin, query)).statusCode).toBe(400);
		}
	});

	it('reports a former leader and related run, foreign participants, misplaced Dinoz and nested links', async () => {
		const admin = await createTestUser({ role: 'ADMIN' });
		const old = await fixture('stepp');
		const current = await fixture('stepp', old.user);
		const outsider = await createTestUser();
		const bad = await createTestDinoz({ userId: outsider.id, placeId: PlaceEnum.DINOVILLE });
		const nested = await createTestDinoz({ userId: outsider.id, placeId: PlaceEnum.DINOVILLE });
		await prisma.dinoz.update({ where: { id: old.leader.id }, data: { leaderId: current.leader.id } });
		await prisma.dinoz.update({ where: { id: bad.id }, data: { leaderId: old.leader.id } });
		await prisma.dinoz.update({ where: { id: nested.id }, data: { leaderId: bad.id } });
		const response = await get(admin);
		expect(response.statusCode, response.body).toBe(200);
		const entry = response.json().entries.find((row: { runId: string }) => row.runId === old.run.id);
		expect(entry.findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'leader-is-follower', dinozId: old.leader.id }),
				expect.objectContaining({ code: 'overlapping-run', relatedRunId: current.run.id }),
				expect.objectContaining({ code: 'owner-mismatch', dinozId: bad.id }),
				expect.objectContaining({ code: 'location-mismatch', dinozId: bad.id }),
				expect.objectContaining({ code: 'nested-follower', dinozId: nested.id })
			])
		);
	});

	it('classifies legacy combats, receipts and recovery holds without altering state or exposing private fields', async () => {
		const admin = await createTestUser({ role: 'ADMIN' });
		const f = await fixture('mbegin');
		const pending = await attempt(f, 'PREPARED', 0);
		await attempt(f, 'PROCESSING', 1);
		await attempt(f, 'REVIEW', 2);
		const complete = await attempt(f, 'COMPLETED', 3, { result: true });
		const wrong = await attempt(f, 'COMPLETED', 4);
		await prisma.mtDungeonFightReceipt.create({
			data: {
				runId: f.run.id,
				userId: admin.id,
				leaderDinozId: f.leader.id,
				attemptId: wrong.id,
				token: wrong.token,
				scenarioIndex: wrong.scenarioIndex,
				result: Prisma.JsonNull
			}
		});
		const archiveId = randomUUID();
		await prisma.mtDungeonFightRecovery.create({
			data: {
				runId: archiveId,
				userId: f.user.id,
				leaderDinozId: f.leader.id,
				dungeonId: 'mbegin',
				attemptId: pending.id,
				tokens: [pending.token],
				operatorId: admin.id,
				reason: privateReason,
				fingerprint: 'f'.repeat(64),
				evidence: { raw: privateReason }
			}
		});
		await prisma.userItems.create({
			data: { userId: f.user.id, itemId: itemList[Item.HOT_BREAD].itemId, quantity: 2 }
		});
		await prisma.dinozCatch.create({ data: { dinozId: f.leader.id, hp: 16, monsterId: Monster.GOUPIGNON } });
		await prisma.mtDungeonProgress.create({
			data: {
				userId: f.user.id,
				leaderDinozId: f.leader.id,
				dungeonId: 'mbegin',
				stageStates: {
					mbegin_0: { keys: [true], flags: [1], fog: null }
				}
			}
		});
		const before = await snapshot();
		const active = await get(admin);
		const receipts = await get(admin, '?scope=receipts');
		const held = await get(admin, '?scope=recovery');
		for (const response of [active, receipts, held]) {
			expect(response.statusCode, response.body).toBe(200);
			for (const privateValue of [pending.token, wrong.token, privateSeed, privateReason, 'f'.repeat(64)]) {
				expect(response.body).not.toContain(privateValue);
			}
		}
		expect(active.json().entries[0].findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'prepared-unverified', attemptId: pending.id, severity: 'review' }),
				expect.objectContaining({ code: 'processing-pending' }),
				expect.objectContaining({ code: 'review-pending' }),
				expect.objectContaining({ code: 'receipt-missing', attemptId: complete.id }),
				expect.objectContaining({ code: 'receipt-malformed', receiptId: wrong.id }),
				expect.objectContaining({ code: 'receipt-contradictory', receiptId: wrong.id }),
				expect.objectContaining({ code: 'legacy-reentry-hold', relatedRunId: archiveId })
			])
		);
		expect(
			receipts
				.json()
				.entries[0].findings.map((issue: { code: string }) => issue.code)
				.sort()
		).toEqual(['receipt-contradictory', 'receipt-malformed']);
		expect(held.json().entries[0]).toMatchObject({ runId: archiveId, findings: [{ code: 'legacy-reentry-hold' }] });
		expect(await snapshot()).toEqual(before);
	});

	it('keeps an intact historical receipt classifiable after the run was removed and the Dinoz transferred', async () => {
		const admin = await createTestUser({ role: 'ADMIN' });
		const f = await fixture('mcuzco');
		const buyer = await createTestUser();
		const completed = await attempt(f, 'COMPLETED', 0);
		await prisma.mtDungeonFightReceipt.create({
			data: {
				runId: f.run.id,
				userId: f.user.id,
				leaderDinozId: f.leader.id,
				attemptId: completed.id,
				token: completed.token,
				scenarioIndex: completed.scenarioIndex,
				result: receiptResult(f.leader.id, f.run.mapId)
			}
		});
		const live = await get(admin);
		expect(live.json().entries[0].findings).toEqual([]);
		await prisma.mtDungeonRun.delete({ where: { id: f.run.id } });
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { userId: buyer.id } });
		const before = await snapshot();
		const response = await get(admin, '?scope=receipts');
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json().entries[0]).toMatchObject({ runId: f.run.id, userId: f.user.id, findings: [] });
		expect(await snapshot()).toEqual(before);
	});
});
