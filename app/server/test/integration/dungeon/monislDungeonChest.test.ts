import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { isMtDungeonBlockUnlocked } from '@dinorpg/core/models/dungeon/dungeon.blocks.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { applyMtDungeonCommandBatch, createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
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
const chests = [
	{ mapId: 'mquetz_0', index: 9, level: 0, x: 123, y: 57, display: 'surviv', itemId: Item.SURVIVING_RATION, count: 1 },
	{ mapId: 'mquetz_0', index: 13, level: 0, x: 113, y: 13, display: 'irma', itemId: Item.POTION_IRMA, count: 10 },
	{ mapId: 'mcuzco_1', index: 0, level: 3, x: 14, y: 12, display: 'irma', itemId: Item.POTION_IRMA, count: 24 },
	{ mapId: 'mcuzco_1', index: 1, level: 8, x: 2, y: 3, display: 'hotpan', itemId: Item.HOT_BREAD, count: 5 }
] as const;
const firstChest = chests[0];
type Owner = Awaited<ReturnType<typeof createTestUser>>;

let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	feature.enabled = true;
	await cleanDatabase();
});
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

function tiles(mapId: string, index: number) {
	const { map } = archive.configuration(mapId);
	return map.levels.flatMap(({ rooms }, level) =>
		rooms.flatMap(({ item }) =>
			item?.kind === 'IScenario' && item.value === index ? [{ x: item.x, y: item.y, level }] : []
		)
	);
}

function approach(mapId: string, index: number, flags: number[]) {
	const cfg = archive.configuration(mapId);
	const tile = tiles(mapId, index)[0];
	if (!tile) throw new Error('No original scenario tile');
	const { x, y, level: l } = tile;
	for (const [dx, dy] of directions) {
		const position = { x: x - dx, y: y - dy, l };
		if (!cfg.map.levels[l]!.table[position.x]?.[position.y]) continue;
		const session = { ...createMtDungeonSession(cfg), position, flags };
		const command = { ...position, dx, dy, dl: 0 };
		const step = applyMtDungeonCommandBatch(cfg, session, [command]);
		if (step.ok && step.session.pending?.kind === 'scenario') return { session, command, cfg, pending: step.session };
	}
	throw new Error('No approach to ' + mapId + '#' + index);
}

async function fixture(
	chest: { mapId: string; index: number } = firstChest,
	owner?: Owner,
	dinozId?: number,
	flags: number[] = []
) {
	const dungeonId = chest.mapId.split('_')[0]!;
	const placeId = Object.values(placeListv2).find(
		place => place.name === archive.definition(dungeonId).enter.place
	)!.placeId;
	const user = owner ?? (await createTestUser({ withTutorial: false }));
	const leader =
		dinozId === undefined
			? await createTestDinoz({ userId: user.id, placeId, fight: true, life: 40, level: 20, canRename: false })
			: await prisma.dinoz.update({ where: { id: dinozId }, data: { placeId, fight: true } });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	const position = approach(chest.mapId, chest.index, flags);
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, position.session)).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	return { chest, dungeonId, user, leader, identity, run, placeId, ...position, base: '/api/dungeon/mt/' + leader.id };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function at(f: Fixture, route: string, payload: InjectOptions['payload'], user = f.user) {
	return server.inject({
		method: 'POST',
		url: f.base + route,
		headers: { cookie: createAuthCookie(server, user) },
		payload
	});
}
async function approachViaHttp(f: Fixture, revision = 0) {
	const arrived = await at(f, '/commands', { revision, commands: [f.command] });
	expect(arrived.statusCode, arrived.body).toBe(200);
	expect(arrived.json().session.pending).toEqual({ kind: 'scenario' });
	return arrived.json().session.revision as number;
}
function openChest(f: Fixture, revision = 1) {
	return at(f, '/scenario/resolve', { revision, lang: 'es' });
}
function accepts(response: Awaited<ReturnType<typeof openChest>>) {
	expect(response.statusCode, response.body).toBe(200);
	return response.json();
}
async function snapshot(f: Fixture) {
	const userId = f.user.id;
	return {
		run: await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } }),
		claims: await prisma.monislDungeonChestClaim.findMany({
			where: { userId },
			orderBy: [{ mapId: 'asc' }, { scenarioIndex: 'asc' }]
		}),
		items: await prisma.userItems.findMany({ where: { userId }, orderBy: { itemId: 'asc' } })
	};
}
async function returnThroughEntrance(f: Fixture) {
	const cfg = archive.configuration(f.dungeonId + '_0');
	const session = await prismaMtDungeonRunRepository.load(f.identity);
	if (!session || session.mapId !== cfg.mapId) throw new Error('Fixture must already be on its entrance stage');
	const point = cfg.map.start;
	await prisma.mtDungeonRun.update({
		where: { id: f.run.id },
		data: mtDungeonRunData({
			...session,
			position: point,
			locked: true,
			pending: { kind: 'boundary-start', from: point, to: point, flag: null, itemValue: null }
		})
	});
	expect(accepts(await at(f, '/world/exit', { revision: session.revision })).kind).toBe('return');
}

describe('J7.3-D original Island chests', () => {
	it('recovers the full inventory from decoded tiles and distinguishes the Cuzcús tablet from a reward', () => {
		const inventory = ['mbegin', 'mquetz', 'mcuzco'].flatMap(id =>
			archive.definition(id).stages.flatMap((stage, n) =>
				stage.scenarios.flatMap(s => {
					if (s.kind.type !== 'object') return [];
					const mapId = id + '_' + n;
					const { key: display, count } = s.kind;
					const item = Object.values(itemList).find(item => item.display === display)!;
					expect(s.icon).toBe('chest');
					return tiles(mapId, s.index).map(tile => ({
						mapId,
						index: s.index,
						...tile,
						display,
						itemId: item.itemId,
						count
					}));
				})
			)
		);
		expect(inventory).toEqual(chests);
		expect(archive.definition('mcuzco').stages[2]!.scenarios[1]).toMatchObject({
			icon: 'chest',
			kind: { type: 'none' }
		});
		expect(archive.definition('mcuzco').stages[2]!.scenarios[2]!.kind).toEqual({ type: 'block', scenarioIndexes: [1] });
	});

	it.each(chests)('awards the original $display × $count in $mapId scenario $index exactly once', async chest => {
		const f = await fixture(chest);
		await approachViaHttp(f);
		const response = accepts(await openChest(f));
		expect(response.reward).toEqual({ type: 'item', itemId: chest.itemId, quantity: chest.count });
		expect(response.session).toMatchObject({ revision: 2, locked: false, pending: null });
		expect(response.session).not.toHaveProperty('flags');
		const after = await snapshot(f);
		expect(after.run?.flags).toContain(f.pending.pending!.flag);
		expect(after.items).toEqual([expect.objectContaining({ itemId: chest.itemId, quantity: chest.count })]);
		expect(after.claims).toEqual([
			{
				userId: f.user.id,
				dungeonId: f.dungeonId,
				mapId: chest.mapId,
				scenarioIndex: chest.index,
				claimedAt: expect.any(Date)
			}
		]);
		expect((await openChest(f)).json()).toMatchObject({ code: 'stale-revision' });
		expect(await snapshot(f)).toEqual(after);
		expect(await prisma.monislDungeonGoldReserve.count()).toBe(0);
	});

	it('allows different chest scenarios granting the same object to compose on one account', async () => {
		const f = await fixture(chests[1]);
		await approachViaHttp(f);
		accepts(await openChest(f));
		await returnThroughEntrance(f);
		const g = await fixture(chests[2], f.user);
		await approachViaHttp(g);
		accepts(await openChest(g));
		const state = await snapshot(g);
		expect(state.claims).toHaveLength(2);
		expect(state.items).toEqual([expect.objectContaining({ itemId: Item.POTION_IRMA, quantity: 34 })]);
	});

	it.each([false, true])(
		'serializes two requests on the same account and tile (second leader: %s)',
		async otherLeader => {
			const f = await fixture();
			await approachViaHttp(f);
			const g = otherLeader ? await fixture(firstChest, f.user) : f;
			if (otherLeader) await approachViaHttp(g);
			const key = { kind: 'gameplay', userId: f.user.id } as const;
			const [a, b] = await withAdvisoryBarrier([key], async holder => {
				const one = await startQueued(holder, key, 1, () => openChest(f));
				const two = await startQueued(holder, key, 2, () => openChest(g));
				await holder.release();
				return Promise.all([one.result, two.result]);
			});
			expect(accepts(a).reward.type).toBe('item');
			if (otherLeader) {
				const peer = accepts(b);
				expect(peer.reward).toEqual({ type: 'none' });
				expect((await prismaMtDungeonRunRepository.load(g.identity))?.flags).toContain(g.pending.pending!.flag);
			} else expect(b.json()).toMatchObject({ code: 'stale-revision' });
			const after = await snapshot(f);
			expect(after.claims).toHaveLength(1);
			expect(after.items[0]!.quantity).toBe(1);
		}
	);

	it.each(['return', 'defeat'] as const)(
		'preserves the claim after %s and lets another leader discover the chest without payout',
		async exit => {
			const f = await fixture();
			await approachViaHttp(f);
			accepts(await openChest(f));
			const after = await snapshot(f);
			if (exit === 'return') await returnThroughEntrance(f);
			else {
				await prisma.dinoz.update({ where: { id: f.leader.id }, data: { life: 0 } });
				expect(accepts(await at(f, '/defeat/evacuate', { revision: 2 })).evacuated).toBe(true);
			}
			expect(await snapshot(f)).toEqual({ ...after, run: null });
			const g = await fixture(firstChest, f.user);
			await approachViaHttp(g);
			const seen = accepts(await openChest(g));
			expect(seen.reward).toEqual({ type: 'none' });
			expect((await prismaMtDungeonRunRepository.load(g.identity))?.flags).toContain(g.pending.pending!.flag);
			expect(await prisma.mtDungeonProgress.count({ where: f.identity })).toBe(1);
			expect((await snapshot(g)).items).toEqual(after.items);
		}
	);

	it('refuses a partial reward at the quantity limit and retries successfully when the exact space is free', async () => {
		const chest = chests[3];
		const f = await fixture(chest);
		await approachViaHttp(f);
		const inventory = { userId: f.user.id, itemId: chest.itemId };
		const max = itemList[chest.itemId].maxQuantity;
		await prisma.userItems.create({ data: { ...inventory, quantity: max - chest.count + 1 } });
		const before = await snapshot(f);
		expect((await openChest(f)).json()).toMatchObject({ code: 'maxQuantityInventory' });
		expect(await snapshot(f)).toEqual(before);
		await prisma.userItems.update({ where: { itemId_userId: inventory }, data: { quantity: max - chest.count } });
		expect(accepts(await openChest(f)).reward.quantity).toBe(chest.count);
		expect((await snapshot(f)).items[0]!.quantity).toBe(max);
	});

	it.each(['BEFORE', 'AFTER'] as const)(
		'rolls back the receipt and the expedition when PostgreSQL fails %s inventory insertion',
		async timing => {
			const f = await fixture();
			await approachViaHttp(f);
			const before = await snapshot(f);
			await prisma.$executeRawUnsafe(
				"CREATE FUNCTION j73d_test_abort() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected J7.3-D failure'; END; $$"
			);
			try {
				await prisma.$executeRawUnsafe(
					'CREATE TRIGGER j73d_test_abort ' +
						timing +
						' INSERT ON "user_items" FOR EACH ROW EXECUTE FUNCTION j73d_test_abort()'
				);
				expect((await openChest(f)).statusCode).toBe(500);
				expect(await snapshot(f)).toEqual(before);
			} finally {
				await prisma.$executeRawUnsafe('DROP FUNCTION j73d_test_abort() CASCADE');
			}
			expect(accepts(await openChest(f)).reward.type).toBe('item');
		}
	);

	it('rejects invalid revisions, ownership, pending tile geometry, scenario indexes, locations and suspension', async () => {
		const f = await fixture();
		await approachViaHttp(f);
		const before = await snapshot(f);
		expect((await openChest(f, 0)).json().code).toBe('stale-revision');
		expect((await at(f, '/scenario/resolve', { revision: 1, scenarioIndex: 9, quantity: 100 })).statusCode).toBe(400);
		expect((await at(f, '/scenario/resolve', { revision: 1 }, await createTestUser())).statusCode).toBe(404);
		for (const pending of [
			{ ...f.pending.pending!, itemValue: 13 },
			{ ...f.pending.pending!, to: { ...f.pending.pending!.to, x: 999 } }
		]) {
			await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData({ ...f.pending, pending }) });
			expect((await openChest(f)).json().code).toBe('inconsistent-pending');
		}
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(f.pending) });
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: PlaceEnum.DINOVILLE } });
		expect((await openChest(f)).json().code).toBe('invalid-party');
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: f.placeId } });
		feature.enabled = false;
		expect((await openChest(f)).json().code).toBe('monisl-disabled');
		const final = await snapshot(f);
		expect(final.items).toEqual(before.items);
		expect(final.claims).toEqual(before.claims);
		expect(final.run).toMatchObject({ revision: 1, locked: true });
	});

	it('leaves a pending combat attempt and the chest untouched for J7.1 recovery', async () => {
		const f = await fixture();
		await approachViaHttp(f);
		const attempt = await prisma.mtDungeonFightAttempt.create({
			data: {
				runId: f.run.id,
				mapId: f.chest.mapId,
				revision: 1,
				scenarioIndex: 0,
				pendingJson: '{}',
				monsterKeys: ['singmu'],
				fightSeed: 'legacy-evidence',
				status: 'REVIEW'
			}
		});
		const before = await snapshot(f);
		expect((await openChest(f)).json().code).toBe('fight-recovery-required');
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonFightAttempt.findUnique({ where: { id: attempt.id } })).toEqual(attempt);
	});

	it('preserves the saved flag of an older leader without claiming or inferring an earlier delivery', async () => {
		const f = await fixture();
		const other = await createTestDinoz({ userId: f.user.id, placeId: f.placeId });
		const saved = await prisma.mtDungeonProgress.create({
			data: {
				userId: f.user.id,
				leaderDinozId: other.id,
				dungeonId: f.dungeonId,
				stageStates: { [f.chest.mapId]: { keys: f.session.keys, flags: [f.pending.pending!.flag], fog: f.session.fog } }
			}
		});
		await approachViaHttp(f);
		const before = await snapshot(f);
		expect((await openChest(f)).json().code).toBe('chest-review-required');
		expect(await snapshot(f)).toEqual(before);
		expect(await prisma.mtDungeonProgress.findFirst()).toEqual(saved);
	});

	it('consumes the Cloacas text and Cuzcús tablet without claiming a chest and retains the tablet unlock', async () => {
		const text = await fixture({ mapId: 'mbegin_0', index: 0 });
		await approachViaHttp(text);
		expect(accepts(await openChest(text)).reward).toEqual({ type: 'none' });
		const tablet = await fixture({ mapId: 'mcuzco_2', index: 1 });
		expect(isMtDungeonBlockUnlocked(tablet.cfg.blockRules, 2, [])).toBe(false);
		await approachViaHttp(tablet);
		const result = accepts(await openChest(tablet));
		expect(result.reward).toEqual({ type: 'none' });
		const settled = await prismaMtDungeonRunRepository.load(tablet.identity);
		expect(isMtDungeonBlockUnlocked(tablet.cfg.blockRules, 2, settled!.flags)).toBe(true);
		expect(await prisma.monislDungeonChestClaim.count()).toBe(0);
		expect(await prisma.monislDungeonCompletion.count()).toBe(0);
	});

	it('keeps receipt ownership across a real market transfer and allows the buyer’s independent claim', async () => {
		const seller = await fixture();
		await approachViaHttp(seller);
		accepts(await openChest(seller));
		await returnThroughEntrance(seller);
		const recorded = await snapshot(seller);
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
		const { id } = accepts(listed);
		const headers = { cookie: createAuthCookie(server, buyer) };
		accepts(
			await server.inject({
				method: 'POST',
				url: '/api/market/' + id + '/bid',
				headers,
				payload: { value: Math.ceil(MARKET_MIN_VALUE / 1000) }
			})
		);
		await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
		expect(await expireMarketOffer(id)).toBe(true);
		accepts(await server.inject({ method: 'POST', url: '/api/market/' + id + '/claim', headers }));
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: seller.leader.id } })).toMatchObject({
			userId: buyer.id
		});
		expect(await prisma.monislDungeonChestClaim.count({ where: { userId: buyer.id } })).toBe(0);
		const recipient = await fixture(firstChest, buyer, seller.leader.id);
		await approachViaHttp(recipient);
		expect(accepts(await openChest(recipient)).reward.type).toBe('item');
		expect((await snapshot(recipient)).claims).toHaveLength(1);
		expect(await snapshot(seller)).toEqual(recorded);
	});

	it('consumes the pending scenario in a fresh process without repeating the reward or changing the receipt time', async () => {
		const f = await fixture();
		await approachViaHttp(f);
		accepts(await openChest(f));
		await returnThroughEntrance(f);
		const saved = await snapshot(f);
		const entrant = await fixture(firstChest, f.user);
		await approachViaHttp(entrant);
		const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
		const script = [
			'import { assertTestDatabase } from ' + moduleUrl('test/helpers/assert-test-database.ts'),
			'import { prisma } from ' + moduleUrl('src/prisma.ts'),
			'import config from ' + moduleUrl('src/config/game.config.ts'),
			'import { resolveMtDungeonScenarioReward } from ' +
				moduleUrl('src/Dungeon/Service/mtDungeonScenarioReward.service.ts'),
			'try { await assertTestDatabase(); config.world.activeFeatures = [...config.world.activeFeatures, "monisl"];',
			'const result = await resolveMtDungeonScenarioReward(JSON.parse(process.env.J73D_PROBE), 1, "es");',
			'console.log("J73D " + JSON.stringify(result)); } finally { await prisma.$disconnect(); }'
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
			{ env: { ...process.env, J73D_PROBE: JSON.stringify(entrant.identity) }, timeout: 15_000 }
		);
		const line = stdout.split(/\r?\n/).find(value => value.startsWith('J73D '));
		expect(line && JSON.parse(line.slice(5))).toMatchObject({ reward: { type: 'none' }, session: { revision: 2 } });
		expect(await snapshot(f)).toEqual(saved);
	}, 25_000);

	it.each([
		{ mapId: 'stepp_0', index: 1, itemId: Item.HOT_BREAD },
		{ mapId: 'katak_0', index: 2, itemId: Item.POTION_IRMA },
		{ mapId: 'labo_0', index: 0, itemId: Item.POTION_IRMA }
	])('keeps original object awards and legacy caps in $mapId while MONISL is disabled', async chest => {
		feature.enabled = false;
		const f = await fixture(chest);
		const item = itemList[chest.itemId];
		await prisma.userItems.create({ data: { userId: f.user.id, itemId: item.itemId, quantity: item.maxQuantity } });
		await approachViaHttp(f);
		const result = accepts(await openChest(f));
		const scenario = archive.definition(f.dungeonId).stages[0]!.scenarios[chest.index]!;
		expect(scenario.kind.type).toBe('object');
		if (scenario.kind.type !== 'object') throw new Error('Expected an original object');
		expect(result.reward).toEqual({ type: 'item', itemId: item.itemId, quantity: scenario.kind.count });
		const after = await snapshot(f);
		expect(after.items[0]!.quantity).toBe(item.maxQuantity + scenario.kind.count);
		expect(after.claims).toEqual([]);
	});
});
