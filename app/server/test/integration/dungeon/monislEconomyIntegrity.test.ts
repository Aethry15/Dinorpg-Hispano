import { randomUUID } from 'node:crypto';

import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { mtDungeonRunData } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { getOrCreateMonislGoldReserveTx } from '../../../src/Dungeon/Service/monislDungeonGold.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { listMtDungeonIntegrity } from '../../../src/Dungeon/Service/mtDungeonIntegrity.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';
import { createLegacyMonislGoldReserve } from '../../helpers/monislLegacyGold.fixture.js';
import { createFixturePlayerSession } from '../../helpers/player-session.js';

const archive = getMtDungeonArchive();
const endpoint = '/api/admin/mt-dungeon/integrity?scope=economy';
let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(cleanDatabase);
afterAll(async () => server.close());

type User = Awaited<ReturnType<typeof createTestUser>>;
async function get(user?: User, url = endpoint) {
	return server.inject({ method: 'GET', url, headers: user ? { cookie: await createFixturePlayerSession(user.id) } : {} });
}

const allocate = (userId: string, dungeonId: string) =>
	prisma.$transaction(tx => getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, min => min));

async function accountSnapshot() {
	return {
		reserves: await prisma.monislDungeonGoldReserve.findMany({ orderBy: { dungeonId: 'asc' } }),
		deposits: await prisma.monislDungeonGoldDeposit.findMany({
			orderBy: [{ mapId: 'asc' }, { level: 'asc' }, { x: 'asc' }, { y: 'asc' }]
		}),
		chests: await prisma.monislDungeonChestClaim.findMany({ orderBy: [{ mapId: 'asc' }, { scenarioIndex: 'asc' }] }),
		completions: await prisma.monislDungeonCompletion.findMany({ orderBy: { dungeonId: 'asc' } }),
		runs: await prisma.mtDungeonRun.findMany({ orderBy: { id: 'asc' } }),
		exits: await prisma.mtDungeonSuspendedExit.findMany({ orderBy: { runId: 'asc' } }),
		pools: await prisma.mtDungeonGoldPool.findMany({ orderBy: { dungeonId: 'asc' } }),
		saves: await prisma.mtDungeonProgress.findMany({ orderBy: { leaderDinozId: 'asc' } }),
		wallets: await prisma.userWallet.findMany({ orderBy: [{ userId: 'asc' }, { type: 'asc' }] }),
		items: await prisma.userItems.findMany({ orderBy: [{ userId: 'asc' }, { itemId: 'asc' }] }),
		dinoz: await prisma.dinoz.findMany({ orderBy: { id: 'asc' } }),
		logs: await prisma.gameLog.count()
	};
}

it.each([
	['beta', [20_000, 50_000, 280_000]],
	['historical', [60_000, 180_000, 560_000]]
] as const)(
	'reports valid %s reserves and completion for all three dungeons without writing',
	async (version, totals) => {
		const admin = await createTestUser({ role: 'ADMIN' });
		const owner = await createTestUser();
		for (const [dungeonId, finalMapId] of [
			['mbegin', 'mbegin_0'],
			['mquetz', 'mquetz_0'],
			['mcuzco', 'mcuzco_2']
		] as const) {
			if (version === 'historical') await createLegacyMonislGoldReserve(owner.id, dungeonId);
			else {
				const { deposits } = await allocate(owner.id, dungeonId);
				const { userId, mapId, level, x, y } = deposits[0]!;
				await prisma.monislDungeonGoldDeposit.update({
					where: { userId_dungeonId_mapId_level_x_y: { userId, dungeonId, mapId, level, x, y } },
					data: { claimedAt: new Date() }
				});
			}
			await prisma.monislDungeonCompletion.create({ data: { dungeonId, finalMapId, userId: owner.id } });
		}
		const before = await accountSnapshot();
		const { entries } = await listMtDungeonIntegrity(admin.id, { scope: 'economy', userId: owner.id, limit: 25 });
		for (const [index, count] of [4, 9, 38].entries()) {
			const total = totals[index];
			const record = entries[index];
			expect(record).toMatchObject({
				coherent: true,
				findings: [],
				normalExitCorrelation: 'not-recorded',
				reserve: {
					expectedDepositCount: count,
					assignedDepositCount: count,
					assignedGold: total,
					claimedDepositCount: 1
				}
			});
			expect(record.reserve.claimedGold + record.reserve.pendingGold).toBe(total);
			expect(record.completion.completedAt).toBeTruthy();
		}
		expect(await accountSnapshot()).toEqual(before);
	}
);

it('denies legacy admin HTTP access to player sessions and checks operator-only filtering without creating reserves', async () => {
	const admin = await createTestUser({ role: 'ADMIN' });
	const player = await createTestUser();
	const other = await createTestUser();
	expect((await get()).statusCode).toBe(401);
	expect((await get(player)).statusCode).toBe(403);
	expect((await get(admin)).statusCode).toBe(403);
	await expect(listMtDungeonIntegrity(player.id, { scope: 'economy', limit: 25 })).rejects.toMatchObject({
		code: 'forbidden'
	});
	const report = await listMtDungeonIntegrity(admin.id, { scope: 'economy', userId: other.id, dungeonId: 'mbegin', limit: 25 });
	expect(report).toMatchObject({
		nextAfter: null,
		entries: [{ userId: other.id, dungeonId: 'mbegin', coherent: true, findings: [], reserve: null, completion: null }]
	});
	expect(JSON.stringify(report)).not.toContain(player.id);
	let cursor: string | null = null;
	const visited: string[] = [];
	do {
		const { entries, nextAfter } = await listMtDungeonIntegrity(admin.id, {
			scope: 'economy', dungeonId: 'mbegin', limit: 1, ...(cursor ? { after: cursor } : {})
		});
		expect(entries).toHaveLength(1);
		visited.push(entries[0].userId);
		cursor = nextAfter;
	} while (cursor && visited.length <= 3);
	expect(visited).toEqual([admin.id, player.id, other.id].sort());
	expect(await prisma.monislDungeonGoldReserve.count()).toBe(0);
});

it('reports incompatible deposits, receipts and historical flags without discarding evidence', async () => {
	const admin = await createTestUser({ role: 'ADMIN' });
	const owner = await createTestUser();
	const leader = await createTestDinoz({ userId: owner.id });
	const { reserve, deposits } = await allocate(owner.id, 'mquetz');
	const { userId, dungeonId, mapId, level, x, y } = deposits[0]!;
	const identity = { userId, dungeonId, mapId, level, x, y };
	await prisma.monislDungeonGoldDeposit.delete({ where: { userId_dungeonId_mapId_level_x_y: identity } });
	await prisma.monislDungeonGoldDeposit.create({ data: { ...identity, mapId: 'mquetz_99', amount: 1 } });
	const cfg = archive.configuration(mapId);
	const chestTile = cfg.map.levels[0]!.rooms.find(({ item }) => item?.kind === 'IScenario' && item.value === 9)!.item!;
	const session = createMtDungeonSession(cfg, false);
	session.flags = [getMtFlagIndex(cfg.map, level, x, y)];
	session.stageStates[mapId] = {
		flags: [getMtFlagIndex(cfg.map, 0, chestTile.x, chestTile.y)],
		keys: [...session.keys],
		fog: null
	};
	await prisma.mtDungeonRun.create({ data: { userId, leaderDinozId: leader.id, ...mtDungeonRunData(session) } });
	await prisma.mtDungeonProgress.create({ data: { userId, leaderDinozId: leader.id, dungeonId, stageStates: [] } });
	await prisma.monislDungeonChestClaim.createMany({
		data: [
			{ userId, dungeonId, mapId, scenarioIndex: 13 },
			{ userId, dungeonId: 'mcuzco', mapId: 'mcuzco_2', scenarioIndex: 1 }
		]
	});
	const badExitId = randomUUID();
	await prisma.mtDungeonSuspendedExit.create({
		data: {
			runId: badExitId,
			userId,
			leaderDinozId: leader.id,
			mapId: 'mquetz_99',
			revision: 0,
			entrancePlaceId: leader.placeId
		}
	});
	await prisma.monislDungeonCompletion.create({
		data: { userId, dungeonId, finalMapId: 'mquetz_99', completedAt: new Date('2099-01-01T00:00:00Z') }
	});
	const initialGold = archive.definition(dungeonId).gold;
	await prisma.mtDungeonGoldPool.create({ data: { dungeonId, initialGold, remainingGold: initialGold - 1 } });
	const before = await accountSnapshot();
	const { entries } = await listMtDungeonIntegrity(admin.id, { scope: 'economy', userId, limit: 25 });
	const temple = entries.find((entry: { dungeonId: string }) => entry.dungeonId === 'mquetz');
	expect(temple.reserve.totalGold).toBe(reserve.totalGold);
	expect(temple.findings.map((finding: { code: string }) => finding.code)).toEqual(
		expect.arrayContaining([
			'gold-allocation-sum',
			'gold-deposit-unexpected',
			'gold-deposit-missing',
			'legacy-global-gold-not-attributable',
			'unreadable-historical-state',
			'completion-final-map',
			'completion-date',
			'suspended-exit-incompatible',
			'historical-chest-flag-without-claim',
			'historical-gold-flag-without-claim'
		])
	);
	expect(temple.suspendedExits).toMatchObject([{ runId: badExitId, mapId: 'mquetz_99' }]);
	expect(temple.normalExitCorrelation).toBe('not-recorded');
	const cuzcus = entries.find((entry: { dungeonId: string }) => entry.dungeonId === 'mcuzco');
	expect(cuzcus.findings).toContainEqual({
		code: 'chest-not-an-object-scenario',
		classification: 'inconsistent',
		mapId: 'mcuzco_2',
		scenarioIndex: 1
	});
	expect(entries.flatMap((entry: { chests: unknown[] }) => entry.chests)).toEqual(
		expect.arrayContaining([
			{ mapId: 'mquetz_0', scenarioIndex: 9, itemKey: 'surviv', quantity: 1 },
			{ mapId: 'mquetz_0', scenarioIndex: 13, itemKey: 'irma', quantity: 10 },
			{ mapId: 'mcuzco_1', scenarioIndex: 0, itemKey: 'irma', quantity: 24 },
			{ mapId: 'mcuzco_1', scenarioIndex: 1, itemKey: 'hotpan', quantity: 5 }
		])
	);
	expect(entries.flatMap((entry: { chests: unknown[] }) => entry.chests)).toHaveLength(4);
	expect(await accountSnapshot()).toEqual(before);
});

it('does not expose undiscovered blocks or another account’s run through player routes with MONISL off', async () => {
	const owner = await createTestUser();
	const other = await createTestUser();
	const leader = await createTestDinoz({ userId: owner.id });
	const cfg = archive.configuration('mcuzco_2');
	expect(cfg.blockRules?.length).toBeGreaterThan(0);
	const session = createMtDungeonSession(cfg);
	session.fog = session.fog!.map(() => 0);
	await prisma.mtDungeonRun.create({
		data: { userId: owner.id, leaderDinozId: leader.id, ...mtDungeonRunData(session) }
	});
	await allocate(owner.id, 'mcuzco');
	const url = '/api/dungeon/mt/' + leader.id;
	const blocks = await get(owner, url + '/blocks');
	expect(blocks.statusCode).toBe(200);
	expect(blocks.json()).toMatchObject({ suspended: true, blocks: [] });
	const view = await get(owner, url + '/view');
	expect(view.statusCode).toBe(200);
	for (const response of [blocks, view, await get(owner, url)]) {
		expect(response.body).not.toMatch(/totalGold|definitionHash|claimedAt|fightSeed|pendingGold|weights/);
	}
	for (const suffix of ['', '/blocks', '/view', '/journal', '/encounter']) {
		const response = await get(other, url + suffix);
		expect(response.statusCode).toBe(404);
		expect(response.json()).toEqual({ code: 'not-found' });
	}
});
