import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { mtDungeonGoldAward } from '@dinorpg/core/models/dungeon/dungeon.gold.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { applyMtDungeonCommandBatch, createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	mtDungeonRunData,
	prismaMtDungeonRunRepository
} from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { expireMarketOffer } from '../../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { startQueued, withAdvisoryBarrier } from '../../helpers/advisoryLockBarrier.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';
import { createLegacyMonislGoldReserve } from '../../helpers/monislLegacyGold.fixture.js';

const feature = vi.hoisted(() => ({ enabled: true }));
vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return feature.enabled ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const archive = getMtDungeonArchive();
const directions = [
	[1, 0],
	[-1, 0],
	[0, 1],
	[0, -1]
] as const;
let server: FastifyInstance;
beforeAll(async () => {
	vi.stubEnv('NODE_ENV', 'development');
	try {
		server = await buildServer({ startBackgroundJobs: false });
		await server.ready();
	} finally {
		vi.unstubAllEnvs();
	}
});
beforeEach(async () => {
	feature.enabled = true;
	await cleanDatabase();
});
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

function deposits(dungeonId: string) {
	return archive.definition(dungeonId).stages.flatMap((_, stage) => {
		const cfg = archive.configuration(dungeonId + '_' + stage);
		return cfg.map.levels.flatMap((floor, l) =>
			floor.rooms.flatMap(({ item }) => {
				if (item?.kind !== 'IGold') return [];
				for (const [dx, dy] of directions) {
					const position = { x: item.x - dx, y: item.y - dy, l };
					if (!floor.table[position.x]?.[position.y]) continue;
					const session = { ...createMtDungeonSession(cfg), position };
					const command = { ...position, dx, dy, dl: 0 };
					const replay = applyMtDungeonCommandBatch(cfg, session, [command]);
					if (replay.ok && replay.session.pending?.kind === 'gold') {
						return [{ cfg, session, command, item, l, pendingSession: replay.session }];
					}
				}
				throw new Error('No valid approach to original gold tile in ' + cfg.mapId);
			})
		);
	});
}
type Tile = ReturnType<typeof deposits>[number];
type Owner = Awaited<ReturnType<typeof createTestUser>>;

async function fixture(dungeonId = 'mbegin', site = deposits(dungeonId)[0]!, owner?: Owner, existingDinozId?: number) {
	const user = owner ?? (await createTestUser({ withTutorial: false }));
	const placeId = Object.values(placeListv2).find(
		place => place.name === archive.definition(dungeonId).enter.place
	)!.placeId;
	const leader =
		existingDinozId === undefined
			? await createTestDinoz({ userId: user.id, placeId, life: 40, fight: true, level: 20, canRename: false })
			: await prisma.dinoz.update({ where: { id: existingDinozId }, data: { placeId, fight: true } });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, site.session)).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	return { user, leader, identity, run, site, dungeonId, placeId, base: '/api/dungeon/mt/' + leader.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function collect(f: Fixture, site = f.site, revision = 0, user = f.user) {
	return server.inject({
		method: 'POST',
		url: f.base + '/commands',
		headers: { cookie: createAuthCookie(server, user) },
		payload: { commands: [site.command], revision }
	});
}

async function arrangePosition(f: Fixture, site: Tile, revision: number) {
	// Establish legitimate one-step approaches without bypassing the real collection route.
	const former = await prismaMtDungeonRunRepository.load(f.identity);
	const session = { ...site.session, revision };
	if (former) {
		session.stageStates = { ...former.stageStates };
		session.flags = [...(former.stageStates[session.mapId]?.flags ?? [])];
		if (former.mapId === session.mapId) session.flags = [...former.flags];
		else session.stageStates[former.mapId] = { flags: former.flags, keys: former.keys, fog: former.fog };
	}
	await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(session) });
}

function collection(response: Awaited<ReturnType<typeof collect>>) {
	expect(response.statusCode, response.body).toBe(200);
	return response.json<{ goldAwarded?: number; walletGold?: number; session: { revision: number; flags: number[] } }>();
}

async function wallet(f: Fixture) {
	return prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: f.user.id, type: 'GOLD' } } });
}

async function snapshot(f: Fixture) {
	const where = { dungeonId: f.dungeonId, userId: f.user.id };
	return {
		wallet: await wallet(f),
		run: await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } }),
		reserve: await prisma.monislDungeonGoldReserve.findUnique({ where: { userId_dungeonId: where } }),
		deposits: await prisma.monislDungeonGoldDeposit.findMany({
			where,
			orderBy: [{ mapId: 'asc' }, { level: 'asc' }, { x: 'asc' }, { y: 'asc' }]
		})
	};
}

async function leave(f: Fixture, revision: number) {
	feature.enabled = false;
	try {
		const result = await server.inject({
			method: 'POST',
			url: f.base + '/suspended-exit',
			headers: { cookie: createAuthCookie(server, f.user) },
			payload: { runId: f.run.id, revision }
		});
		expect(result.statusCode, result.body).toBe(200);
	} finally {
		feature.enabled = true;
	}
}

const island = [
	{ id: 'mbegin', count: 4 },
	{ id: 'mquetz', count: 9 },
	{ id: 'mcuzco', count: 38 }
];

describe('J7.3-C Island gold settlement', () => {
	it('J7.5-E keeps three independent reserves and 51 deposits on the same account', async () => {
		const user = await createTestUser({ withTutorial: false });
		const openingWallet = await prisma.userWallet.findUniqueOrThrow({
			where: { userId_type: { userId: user.id, type: 'GOLD' } }
		});
		let paid = 0;
		for (const { id, count } of island) {
			const f = await fixture(id, deposits(id)[0], user);
			const first = collection(await collect(f));
			expect(first.goldAwarded).toBeGreaterThan(0);
			paid += first.goldAwarded!;
			const current = await snapshot(f);
			expect(current.deposits).toHaveLength(count);
			expect(current.deposits.filter(deposit => deposit.claimedAt)).toHaveLength(1);
			expect(current.deposits.reduce((total, deposit) => total + deposit.amount, 0)).toBe(current.reserve?.totalGold);
		}
		const reserves = await prisma.monislDungeonGoldReserve.findMany({ where: { userId: user.id } });
		expect(reserves.map(reserve => reserve.dungeonId).sort()).toEqual(['mbegin', 'mcuzco', 'mquetz']);
		expect(new Set(reserves.map(reserve => reserve.definitionHash)).size).toBe(3);
		expect(await prisma.monislDungeonGoldDeposit.count({ where: { userId: user.id } })).toBe(51);
		const total = reserves.reduce((sum, reserve) => sum + reserve.totalGold, 0);
		expect(total).toBeGreaterThanOrEqual(350_000);
		expect(total).toBeLessThanOrEqual(420_000);
		const finalWallet = await prisma.userWallet.findUniqueOrThrow({
			where: { userId_type: { userId: user.id, type: 'GOLD' } }
		});
		expect(finalWallet.amount - openingWallet.amount).toBe(paid);
	});

	it.each(island)(
		'pays a stored historical $id amount once and preserves the old reserve and claim date',
		async ({ id }) => {
			const user = await createTestUser({ withTutorial: false });
			const reserve = await createLegacyMonislGoldReserve(user.id, id);
			const paid = await prisma.monislDungeonGoldDeposit.findFirstOrThrow({
				where: { userId: user.id, dungeonId: id, claimedAt: { not: null } }
			});
			const site = deposits(id).find(
				({ cfg, l, item }) => cfg.mapId !== paid.mapId || l !== paid.level || item.x !== paid.x || item.y !== paid.y
			);
			expect(site).toBeDefined();
			const f = await fixture(id, site, user);
			const before = await snapshot(f);
			const { item, cfg, l } = f.site;
			const target = before.deposits.findIndex(
				d => d.mapId === cfg.mapId && d.level === l && d.x === item.x && d.y === item.y
			);
			expect(target).toBeGreaterThanOrEqual(0);
			const unpaid = before.deposits[target]!;
			expect(unpaid.claimedAt).toBeNull();
			expect(before.deposits.filter(deposit => deposit.claimedAt !== null)).toHaveLength(1);
			expect(collection(await collect(f)).goldAwarded).toBe(unpaid.amount);
			const after = await snapshot(f);
			expect(after.reserve).toEqual(reserve);
			expect(after.wallet.amount - before.wallet.amount).toBe(unpaid.amount);
			expect(after.deposits).toEqual(
				before.deposits.map((d, index) => (index === target ? { ...d, claimedAt: expect.any(Date) } : d))
			);
			expect((await collect(f)).json()).toMatchObject({ code: 'conflict' });
			expect(await snapshot(f)).toEqual(after);
		}
	);

	it.each(island)(
		'creates all $count deposits for $id and pays precisely the reserve over successive pickups',
		async ({ id, count }) => {
			const tiles = deposits(id);
			const f = await fixture(id, tiles[0]!);
			const before = await wallet(f);
			const first = collection(await collect(f));
			expect(first.goldAwarded).toBeGreaterThan(0);
			expect(first.session.revision).toBe(2);
			expect(first.session).not.toHaveProperty('flags');
			expect((await prismaMtDungeonRunRepository.load(f.identity))?.flags).toContain(
				f.site.pendingSession.pending!.flag
			);
			const allocated = await snapshot(f);
			expect(allocated.deposits).toHaveLength(count);
			expect(allocated.deposits.filter(d => d.claimedAt)).toHaveLength(1);
			expect(first.walletGold).toBe(before.amount + first.goldAwarded!);
			expect(await prisma.mtDungeonGoldPool.count()).toBe(0);

			let awarded = first.goldAwarded!;
			let revision = first.session.revision;
			for (const tile of tiles.slice(1)) {
				await arrangePosition(f, tile, revision);
				const next = collection(await collect(f, tile, revision));
				expect(next.goldAwarded).toBeGreaterThan(0);
				awarded += next.goldAwarded!;
				revision = next.session.revision;
			}
			const final = await snapshot(f);
			expect(final.deposits.every(d => d.claimedAt instanceof Date)).toBe(true);
			expect(final.reserve).toEqual(allocated.reserve);
			expect(awarded).toBe(final.reserve!.totalGold);
			expect(final.wallet.amount - before.amount).toBe(awarded);
		},
		60_000
	);

	it('rejects a repeated command and gives zero to another leader while marking that run as discovered', async () => {
		const f = await fixture();
		const first = collection(await collect(f));
		const old = await snapshot(f);
		expect((await collect(f)).json()).toMatchObject({ code: 'conflict' });
		expect(await snapshot(f)).toEqual(old);
		await leave(f, first.session.revision);
		const second = await fixture('mbegin', f.site, f.user);
		const rein = collection(await collect(second));
		expect(rein.goldAwarded).toBe(0);
		expect((await prismaMtDungeonRunRepository.load(second.identity))?.flags).toContain(
			f.site.pendingSession.pending!.flag
		);
		expect(await wallet(second)).toEqual(old.wallet);
		expect((await snapshot(second)).deposits).toEqual(old.deposits);
		expect(await prisma.mtDungeonProgress.count({ where: f.identity })).toBe(1);
	});

	it.each([false, true])(
		'serializes two real requests (different deposits: %s) under the account lock',
		async different => {
			const f = await fixture();
			const second = different ? await fixture('mbegin', deposits('mbegin')[1]!, f.user) : f;
			const before = await wallet(f);
			const key = { kind: 'gameplay', userId: f.user.id } as const;
			const [a, b] = await withAdvisoryBarrier([key], async holder => {
				const one = await startQueued(holder, key, 1, () => collect(f));
				const two = await startQueued(holder, key, 2, () => collect(second));
				await holder.release();
				return Promise.all([one.result, two.result]);
			});
			const first = collection(a);
			let paid = first.goldAwarded!;
			if (different) paid += collection(b).goldAwarded!;
			else expect(b.json()).toMatchObject({ code: 'conflict' });
			const after = await snapshot(f);
			expect(await prisma.monislDungeonGoldReserve.count()).toBe(1);
			expect(after.deposits.filter(d => d.claimedAt)).toHaveLength(different ? 2 : 1);
			expect(after.wallet.amount - before.amount).toBe(paid);
		}
	);

	it('rejects stale revisions, forged positions, extra amounts, invalid locations, other owners and suspension', async () => {
		const f = await fixture();
		const before = await snapshot(f);
		expect((await collect(f, f.site, 1)).json()).toMatchObject({ code: 'conflict' });
		expect((await collect(f, { ...f.site, command: { ...f.site.command, l: 99 } })).json()).toMatchObject({
			code: 'stale-position'
		});
		const wrong = await server.inject({
			method: 'POST',
			url: f.base + '/commands',
			headers: { cookie: createAuthCookie(server, f.user) },
			payload: { commands: [f.site.command], revision: 0, goldAwarded: 1 }
		});
		expect(wrong.statusCode).toBe(400);
		const stranger = await createTestUser();
		expect((await collect(f, f.site, 0, stranger)).statusCode).toBe(404);
		const follower = await createTestDinoz({ userId: f.user.id, placeId: PlaceEnum.DINOVILLE });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: f.leader.id } });
		expect((await collect(f)).json()).toMatchObject({ code: 'invalid-party' });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { placeId: f.placeId } });
		feature.enabled = false;
		expect((await collect(f)).json()).toMatchObject({ code: 'monisl-disabled' });
		expect(await snapshot(f)).toEqual(before);
	});

	it('preserves the claim when the leader dies and the party evacuates', async () => {
		const f = await fixture();
		const paid = collection(await collect(f));
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { life: 0 } });
		const before = await snapshot(f);
		const evacuated = await server.inject({
			method: 'POST',
			url: f.base + '/defeat/evacuate',
			headers: { cookie: createAuthCookie(server, f.user) },
			payload: { revision: paid.session.revision }
		});
		expect(evacuated.statusCode, evacuated.body).toBe(200);
		expect(await snapshot(f)).toEqual({ ...before, run: null });
		const next = await fixture('mbegin', f.site, f.user);
		expect(collection(await collect(next)).goldAwarded).toBe(0);
		expect((await snapshot(next)).deposits).toEqual(before.deposits);
	});

	it('preserves invalid live flags from another leader for review', async () => {
		const f = await fixture();
		const unrelated = await fixture('mbegin', deposits('mbegin')[1]!, f.user);
		const suspicious = await prisma.mtDungeonRun.update({
			where: { id: unrelated.run.id },
			data: { flags: [-1] }
		});
		const before = await snapshot(f);
		expect((await collect(f)).json()).toMatchObject({ code: 'gold-review-required' });
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonRun.findUnique({ where: { id: unrelated.run.id } })).toEqual(suspicious);
	});

	it('blocks wallet overflow and preserves eligibility for a later legitimate full payout', async () => {
		const f = await fixture();
		const where = { userId_type: { userId: f.user.id, type: 'GOLD' as const } };
		await prisma.userWallet.update({ where, data: { amount: 2_147_483_647 } });
		const before = await snapshot(f);
		expect((await collect(f)).json()).toMatchObject({ code: 'invalid-wallet' });
		expect(await snapshot(f)).toEqual(before);
		await prisma.userWallet.update({ where, data: { amount: 0 } });
		const paid = collection(await collect(f));
		expect(paid.walletGold).toBe(paid.goldAwarded);
	});

	it.each([
		['BEFORE', 'MonislDungeonGoldDeposit'],
		['AFTER', 'MonislDungeonGoldDeposit'],
		['AFTER', 'UserWallet']
	] as const)('rolls back when PostgreSQL aborts %s UPDATE on %s', async (timing, table) => {
		const f = await fixture();
		const before = await snapshot(f);
		await prisma.$executeRawUnsafe(
			"CREATE FUNCTION j73c_test_abort() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected J7.3-C failure'; END; $$"
		);
		try {
			await prisma.$executeRawUnsafe(
				'CREATE TRIGGER j73c_test_abort ' +
					timing +
					' UPDATE ON "' +
					table +
					'" FOR EACH ROW EXECUTE FUNCTION j73c_test_abort()'
			);
			expect((await collect(f)).statusCode).toBe(500);
			expect(await snapshot(f)).toEqual(before);
		} finally {
			await prisma.$executeRawUnsafe('DROP FUNCTION j73c_test_abort() CASCADE');
		}
		expect(collection(await collect(f)).goldAwarded).toBeGreaterThan(0);
	});

	it('quarantines an unattributed legacy pool and another leader’s saved flag without writing', async () => {
		const f = await fixture();
		const initialGold = archive.definition(f.dungeonId).gold;
		const pool = await prisma.mtDungeonGoldPool.create({
			data: { dungeonId: f.dungeonId, initialGold, remainingGold: initialGold - 1 }
		});
		const before = await snapshot(f);
		expect((await collect(f)).json()).toMatchObject({ code: 'gold-review-required' });
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonGoldPool.findFirst()).toEqual(pool);
		await prisma.mtDungeonGoldPool.delete({ where: { dungeonId: f.dungeonId } });

		const old = await createTestDinoz({ userId: f.user.id, placeId: f.placeId });
		const tile = deposits(f.dungeonId)[1]!;
		const { keys, fog } = tile.session;
		const flag = getMtFlagIndex(tile.cfg.map, tile.l, tile.item.x, tile.item.y);
		const saved = await prisma.mtDungeonProgress.create({
			data: {
				userId: f.user.id,
				leaderDinozId: old.id,
				dungeonId: f.dungeonId,
				stageStates: { [tile.cfg.mapId]: { keys, fog, flags: [flag] } }
			}
		});
		expect((await collect(f)).json()).toMatchObject({ code: 'gold-review-required' });
		expect(await prisma.mtDungeonProgress.findFirst()).toEqual(saved);
		expect(await snapshot(f)).toEqual(before);
	});

	it('blocks incompatible reserves with no mutations and redacts pending historical weights from public responses', async () => {
		const f = await fixture();
		await createLegacyMonislGoldReserve(f.user.id, f.dungeonId);
		await prisma.monislDungeonGoldDeposit.deleteMany({
			where: { userId: f.user.id, mapId: f.site.cfg.mapId, x: f.site.item.x, y: f.site.item.y, level: f.site.l }
		});
		const before = await snapshot(f);
		const rejected = await collect(f);
		expect(rejected.json()).toMatchObject({ code: 'gold-review-required' });
		expect(await snapshot(f)).toEqual(before);
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(f.site.pendingSession) });
		const headers = { cookie: createAuthCookie(server, f.user) };
		const state = await server.inject({ method: 'GET', url: f.base, headers });
		expect(state.json().pending).toEqual({ kind: 'gold' });
		const evidence = await server.inject({ method: 'GET', url: f.base + '/encounter/original-evidence', headers });
		expect(evidence.statusCode, evidence.body).toBe(200);
		expect(evidence.json()).toMatchObject({ kind: 'gold' });
		expect(evidence.json()).not.toHaveProperty('rawMapValue');
		for (const response of [state, evidence, rejected]) {
			expect(response.body).not.toMatch(/totalGold|definitionHash|algorithmVersion|rawMapValue|deposit[s]?"/);
		}
	});

	it('isolates reserves and claims after a real market sale once the expedition has closed', async () => {
		const seller = await fixture();
		const first = collection(await collect(seller));
		await leave(seller, first.session.revision);
		const before = await snapshot(seller);
		await prisma.dinoz.update({ where: { id: seller.leader.id }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
		const buyer = await createTestUser({ withTutorial: false });
		await createTestDinoz({ userId: buyer.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
		await prisma.jobDefinition.create({
			data: {
				key: MARKET_EXPIRATION_JOB_KEY,
				name: 'Expire market offers',
				type: 'INTERVAL',
				timezone: 'UTC',
				lockTimeoutS: 30,
				enabled: true
			}
		});
		const listed = await server.inject({
			method: 'PUT',
			url: '/api/market/',
			headers: { cookie: createAuthCookie(server, seller.user) },
			payload: { dinozId: seller.leader.id, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		expect(listed.statusCode, listed.body).toBe(200);
		const { id } = listed.json<{ id: number }>();
		const headers = { cookie: createAuthCookie(server, buyer) };
		const bid = await server.inject({
			method: 'POST',
			url: '/api/market/' + id + '/bid',
			headers,
			payload: { value: Math.ceil(MARKET_MIN_VALUE / 1000) }
		});
		expect(bid.statusCode, bid.body).toBe(200);
		await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
		expect(await expireMarketOffer(id)).toBe(true);
		const claim = await server.inject({ method: 'POST', url: '/api/market/' + id + '/claim', headers });
		expect(claim.statusCode, claim.body).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: seller.leader.id } })).toMatchObject({
			userId: buyer.id
		});
		expect(await prisma.monislDungeonGoldReserve.count({ where: { userId: buyer.id } })).toBe(0);
		const recipient = await fixture('mbegin', seller.site, buyer, seller.leader.id);
		const gained = collection(await collect(recipient));
		expect(gained.goldAwarded).toBeGreaterThan(0);
		const after = await snapshot(seller);
		expect(after.reserve).toEqual(before.reserve);
		expect(after.deposits).toEqual(before.deposits);
		expect(await prisma.monislDungeonGoldReserve.count()).toBe(2);
	});

	it('recognizes a claimed deposit in a new process and keeps the original claim timestamp', async () => {
		const f = await fixture();
		const paid = collection(await collect(f));
		await leave(f, paid.session.revision);
		const entrant = await fixture('mbegin', f.site, f.user);
		const before = await snapshot(f);
		const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
		const script = [
			'import { assertTestDatabase } from ' + moduleUrl('test/helpers/assert-test-database.ts'),
			'import { prisma } from ' + moduleUrl('src/prisma.ts'),
			'import config from ' + moduleUrl('src/config/game.config.ts'),
			'import { mtDungeonDependencies } from ' + moduleUrl('src/Dungeon/Service/mtDungeonRuntime.service.ts'),
			'import { submitMtDungeonCommands } from ' + moduleUrl('src/Dungeon/Service/mtDungeonSession.service.ts'),
			'try { await assertTestDatabase(); config.world.activeFeatures = [...config.world.activeFeatures, "monisl"];',
			'const { identity, command } = JSON.parse(process.env.J73C_PROBE);',
			'const result = await submitMtDungeonCommands(mtDungeonDependencies(), identity, [command], 0);',
			'console.log("J73C " + JSON.stringify(result)); } finally { await prisma.$disconnect(); }'
		].join('\n');
		const { stdout } = await promisify(execFile)(
			process.execPath,
			[
				'--import',
				pathToFileURL(resolve('node_modules/tsx/dist/loader.mjs')).href,
				'--input-type=module',
				'--eval',
				script
			],
			{
				env: {
					...process.env,
					J73C_PROBE: JSON.stringify({ identity: entrant.identity, command: entrant.site.command })
				},
				timeout: 15_000
			}
		);
		const line = stdout.split(/\r?\n/).find(value => value.startsWith('J73C '));
		expect(line && JSON.parse(line.slice(5))).toMatchObject({ ok: true, goldAwarded: 0, session: { revision: 2 } });
		expect(await snapshot(f)).toEqual(before);
	}, 25_000);

	it.each(['stepp', 'katak', 'labo'])('preserves the shared-pool pickup in %s while MONISL is disabled', async id => {
		feature.enabled = false;
		const f = await fixture(id);
		const before = await wallet(f);
		const total = archive.definition(id).gold;
		const expected = mtDungeonGoldAward(f.site.item.value, total, total);
		const result = collection(await collect(f));
		expect(result).toMatchObject({ goldAwarded: expected, walletGold: before.amount + expected });
		expect(await prisma.mtDungeonGoldPool.findUnique({ where: { dungeonId: id } })).toMatchObject({
			initialGold: total,
			remainingGold: total - expected
		});
		expect(await prisma.monislDungeonGoldReserve.count()).toBe(0);
	});
});
