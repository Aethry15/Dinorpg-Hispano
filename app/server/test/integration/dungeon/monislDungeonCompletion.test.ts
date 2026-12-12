import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { defaultConditionKeyMaps } from '@dinorpg/core/models/conditions/defaultConditionKeyMaps.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { applyMtDungeonCommandBatch, createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { evalCondition } from '@dinorpg/core/models/utils/conditions/evalConditions.js';
import { parseCondition } from '@dinorpg/core/models/utils/conditions/parseConditions.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getDinozFightDataRequest } from '../../../src/Dinoz/Controller/getDinozFight.controller.js';
import {
	mtDungeonRunData,
	prismaMtDungeonRunRepository
} from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import {
	inspectMtDungeonFightRecovery,
	releaseUncertainMtDungeonFight
} from '../../../src/Dungeon/Service/mtDungeonFightRecovery.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { expireMarketOffer } from '../../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { buildConditionContext } from '../../../src/utils/conditions/buildConditionContext.js';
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
// Keep movement routing real without introducing a story or random encounter.
vi.mock(import('../../../src/Fight/Service/fight.service.js'), async original => ({
	...(await original()),
	fightMonstersAtPlace: async (_team, place) => ({
		result: true,
		fighters: [],
		history: [],
		place,
		goldEarned: 0,
		xpEarned: 0,
		levelUp: false,
		totalHpLost: 0,
		hpLost: [],
		itemsUsed: [],
		itemWon: undefined,
		itemWonQuantity: 0,
		monsterHuntLoot: undefined,
		monsterHuntRewards: undefined,
		autoReequipped: [],
		missingReequip: []
	})
}));

const archive = getMtDungeonArchive();
const island = [
	{ id: 'mbegin', mapId: 'mbegin_0', target: PlaceEnum.AVANT_POSTE_FRUTOX, point: { x: 99, y: 36, l: 0 } },
	{ id: 'mquetz', mapId: 'mquetz_0', target: PlaceEnum.RUINES_DE_CUSCOUZ, point: { x: 90, y: 88, l: 0 } },
	{ id: 'mcuzco', mapId: 'mcuzco_2', target: PlaceEnum.RUINES_DE_CUSCOUZ, point: { x: 10, y: 1, l: 1 } }
] as const;
type Owner = Awaited<ReturnType<typeof createTestUser>>;
type Session = ReturnType<typeof createMtDungeonSession>;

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

function exterior(key: string) {
	return Object.values(placeListv2).find(p => p.name === key)!.placeId;
}

function finalFlags() {
	const { map } = archive.configuration('mcuzco_2');
	return map.levels
		.flatMap((floor, level) =>
			floor.rooms.flatMap(({ item }) =>
				item?.kind === 'IScenario' ? [getMtFlagIndex(map, level, item.x, item.y)] : []
			)
		)
		.sort((a, b) => a - b);
}

async function setup(
	id = 'mbegin',
	options: { owner?: Owner; stage?: number; returning?: boolean; flags?: number[] } = {}
) {
	const definition = archive.definition(id);
	const cfg = archive.configuration(id + '_' + (options.stage ?? definition.stages.length - 1));
	const user = options.owner ?? (await createTestUser({ withTutorial: false }));
	const placeId = exterior(definition.enter.place);
	const leader = await createTestDinoz({
		userId: user.id,
		placeId,
		fight: true,
		life: 40,
		level: 40,
		experience: 12,
		canRename: false
	});
	await prisma.dinozStatus.create({ data: { dinozId: leader.id, statusId: DinozStatusId.MONISL } });
	const identity = { userId: user.id, leaderDinozId: leader.id };
	const position = options.returning ? cfg.map.start : cfg.map.exit;
	// Tests of exterior settlement start at the boundary with the Quetzaco route already solved.
	const atQuetzacoExit = cfg.mapId === 'mquetz_0' && !options.returning;
	const keys: boolean[] = [];
	if (atQuetzacoExit) {
		for (const floor of cfg.map.levels)
			for (const { item } of floor.rooms)
				if (item?.kind === 'IKey') {
					while (keys.length <= item.value) keys.push(false);
					keys[item.value] = true;
				}
	}
	const requiredFlags = [...new Set(cfg.blockRules?.flatMap(rule => rule.requiredFlags))].sort((a, b) => a - b);
	const session = {
		...createMtDungeonSession(cfg, false),
		position,
		keys,
		flags: options.flags ?? (cfg.mapId === 'mcuzco_2' ? finalFlags() : atQuetzacoExit ? requiredFlags : [])
	};
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, session)).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	return { id, user, leader, identity, run, session, cfg, placeId, base: '/api/dungeon/mt/' + leader.id };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

function call(user: Owner, method: 'GET' | 'POST' | 'PUT', url: string, payload?: InjectOptions['payload']) {
	return server.inject({
		method,
		url,
		headers: { cookie: createAuthCookie(server, user) },
		...(payload ? { payload } : {})
	});
}
function ok(response: Awaited<ReturnType<typeof call>>) {
	expect(response.statusCode, response.body).toBe(200);
	return response.json();
}
async function boundary(f: Fixture, session = f.session, kind = 'boundary-exit') {
	const cfg = archive.configuration(session.mapId);
	for (const dl of [-1, 1]) {
		const command = { ...session.position, dx: 0, dy: 0, dl };
		const step = applyMtDungeonCommandBatch(cfg, session, [command]);
		if (!step.ok || step.session.pending?.kind !== kind) continue;
		const response = ok(
			await call(f.user, 'POST', f.base + '/commands', { revision: session.revision, commands: [command] })
		);
		expect(response.session.pending).toEqual({ kind });
		return response.session.revision as number;
	}
	throw new Error('No canonical boundary command for ' + session.mapId + '/' + kind);
}
function exit(f: Fixture, revision = 1, user = f.user) {
	return call(user, 'POST', f.base + '/world/exit', { revision, lang: 'es' });
}
function completion(f: Fixture) {
	return prisma.monislDungeonCompletion.findUnique({
		where: { userId_dungeonId: { userId: f.user.id, dungeonId: f.id } }
	});
}
async function assets(f: Fixture) {
	const userId = f.user.id;
	return {
		wallets: await prisma.userWallet.findMany({ where: { userId }, orderBy: { type: 'asc' } }),
		items: await prisma.userItems.findMany({ where: { userId }, orderBy: { itemId: 'asc' } }),
		dinoz: await prisma.dinoz.findMany({
			where: { userId },
			orderBy: { id: 'asc' },
			select: { life: true, experience: true, fight: true, status: { select: { statusId: true } } }
		}),
		reserves: await prisma.monislDungeonGoldReserve.findMany({ where: { userId } }),
		claims: await prisma.monislDungeonChestClaim.findMany({ where: { userId } }),
		rewards: await prisma.userRewards.findMany({ where: { userId } })
	};
}
async function snapshot(f: Fixture) {
	return {
		done: await completion(f),
		run: await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } }),
		progress: await prisma.mtDungeonProgress.findMany({ where: f.identity }),
		places: await prisma.dinoz.findMany({
			where: { userId: f.user.id },
			orderBy: { id: 'asc' },
			select: { placeId: true }
		}),
		assets: await assets(f)
	};
}
async function checkDungeon(userId: string, dinozId: number, dungeonId: string) {
	const user = await getDinozFightDataRequest(dinozId, userId);
	if (!user) throw new Error('Test account missing');
	return evalCondition(
		buildConditionContext(user, dinozId, defaultConditionKeyMaps),
		parseCondition('dungeon(' + dungeonId + ')')
	);
}
function pendingFight(f: Fixture, status: string) {
	return prisma.mtDungeonFightAttempt.create({
		data: {
			runId: f.run.id,
			revision: 0,
			mapId: f.cfg.mapId,
			scenarioIndex: 0,
			pendingJson: '{}',
			status,
			monsterKeys: ['singmu'],
			fightSeed: 'test-evidence'
		}
	});
}

describe('J7.3-E permanent Island completion', () => {
	it.each(island)(
		'registers only the canonical $id exit and moves the actual group with no prize',
		async ({ id, mapId, target, point }) => {
			const f = await setup(id);
			expect(f.cfg.mapId).toBe(mapId);
			expect(f.cfg.map.exit).toEqual(point);
			const follower = await createTestDinoz({ userId: f.user.id, placeId: f.placeId, fight: true });
			await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: f.leader.id } });
			await prisma.userItems.create({ data: { userId: f.user.id, itemId: Item.HOT_BREAD, quantity: 2 } });
			const before = await assets(f);
			expect(await checkDungeon(f.user.id, f.leader.id, id)).toBe(false);
			const revision = await boundary(f);
			expect(ok(await exit(f, revision))).toMatchObject({ kind: 'complete', placeId: target });
			expect(await completion(f)).toMatchObject({ dungeonId: id, finalMapId: mapId, completedAt: expect.any(Date) });
			expect(await checkDungeon(f.user.id, f.leader.id, id)).toBe(true);
			const after = await snapshot(f);
			expect(after.run).toBeNull();
			expect(after.places).toEqual([{ placeId: target }, { placeId: target }]);
			expect(after.progress).toHaveLength(1);
			expect(after.assets).toEqual(before);
		}
	);

	it('preserves the first timestamp and economic rows when another leader completes again', async () => {
		const f = await setup('mquetz');
		await prisma.monislDungeonGoldReserve.create({
			data: {
				userId: f.user.id,
				dungeonId: f.id,
				totalGold: 110000,
				algorithmVersion: 1,
				definitionHash: '24b9c7d46312f5c8df4b12491e31fa5b3a3e57922968bae75cdc8d518f1476fa'
			}
		});
		const marked = new Date('2026-12-04T12:34:56.789Z');
		const gold = await prisma.monislDungeonGoldDeposit.create({
			data: {
				userId: f.user.id,
				dungeonId: f.id,
				mapId: f.cfg.mapId,
				level: 0,
				x: 68,
				y: 85,
				amount: 110000,
				claimedAt: marked
			}
		});
		await prisma.monislDungeonChestClaim.create({
			data: { userId: f.user.id, dungeonId: f.id, mapId: f.cfg.mapId, scenarioIndex: 9, claimedAt: marked }
		});
		ok(await exit(f, await boundary(f)));
		const first = await completion(f);
		const g = await setup('mquetz', { owner: f.user });
		expect(await checkDungeon(g.user.id, g.leader.id, 'mquetz')).toBe(true);
		expect(await checkDungeon(g.user.id, g.leader.id, 'mbegin')).toBe(false);
		const before = await assets(g);
		ok(await exit(g, await boundary(g)));
		expect(await completion(g)).toEqual(first);
		expect(await prisma.monislDungeonCompletion.count()).toBe(1);
		expect(await prisma.monislDungeonGoldDeposit.findFirst()).toEqual(gold);
		expect(await assets(g)).toEqual(before);
	});

	it('serializes two exit requests for one group and stores a single completion', async () => {
		const f = await setup();
		const revision = await boundary(f);
		const key = { kind: 'gameplay', userId: f.user.id } as const;
		const [first, second] = await withAdvisoryBarrier([key], async holder => {
			const a = await startQueued(holder, key, 1, () => exit(f, revision));
			const b = await startQueued(holder, key, 2, () => exit(f, revision));
			await holder.release();
			return Promise.all([a.result, b.result]);
		});
		expect(ok(first).kind).toBe('complete');
		expect(second.statusCode).toBe(404);
		expect(await prisma.monislDungeonCompletion.count()).toBe(1);
	});

	it('rejects wrong owner, stale revision, malformed boundary, and a mismatched party or location', async () => {
		const f = await setup();
		const revision = await boundary(f);
		const before = await snapshot(f);
		expect((await exit(f, revision, await createTestUser())).statusCode).toBe(404);
		expect((await exit(f, revision + 1)).json().code).toBe('conflict');
		const pending = (await prismaMtDungeonRunRepository.load(f.identity))!;
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: { x: 98 } });
		expect((await exit(f, revision)).json().code).toBe('invalid-run');
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(pending) });
		const stranger = await createTestUser();
		const follower = await createTestDinoz({ userId: stranger.id, placeId: f.placeId });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: f.leader.id } });
		expect((await exit(f, revision)).json().code).toBe('invalid-party');
		await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: null } });
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: PlaceEnum.DINOVILLE } });
		expect((await exit(f, revision)).json().code).toBe('invalid-party');
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: f.placeId } });
		expect((await snapshot(f)).done).toBe(before.done);
		expect((await snapshot(f)).progress).toEqual(before.progress);
		expect(await assets(f)).toEqual(before.assets);
	});

	it('only completes Cuzcús after the actual last stage and all three route flags', async () => {
		const f = await setup('mcuzco', { stage: 0 });
		let session = f.session;
		for (const next of ['mcuzco_1', 'mcuzco_2']) {
			const revision = await boundary(f, session);
			expect((await exit(f, revision)).json().code).toBe('wrong-boundary');
			const stepped = ok(await call(f.user, 'POST', f.base + '/transition', { action: 'forward', revision }));
			expect(stepped.mapId).toBe(next);
			expect(stepped).not.toHaveProperty('stageStates');
			expect(await completion(f)).toBeNull();
			const persisted = await prismaMtDungeonRunRepository.load(f.identity);
			expect(persisted).toMatchObject({ mapId: next, revision: stepped.revision });
			session = { ...persisted!, position: archive.configuration(next).map.exit };
			await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(session) });
		}
		const revision = await boundary(f, session);
		expect((await exit(f, revision)).json().code).toBe('completion-requirements');
		for (const omitted of finalFlags()) {
			await prisma.mtDungeonRun.update({
				where: { id: f.run.id },
				data: { flags: finalFlags().filter(flag => flag !== omitted) }
			});
			expect((await exit(f, revision)).json().code).toBe('completion-requirements');
		}
		expect(await completion(f)).toBeNull();
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: { flags: finalFlags() } });
		expect(ok(await exit(f, revision)).kind).toBe('complete');
		expect(await completion(f)).toMatchObject({ finalMapId: 'mcuzco_2' });
	});

	it.each(['PREPARED', 'PROCESSING', 'REVIEW', 'COMPLETED'] as const)(
		'keeps combat evidence with status %s when its settlement cannot be certified',
		async status => {
			const f = await setup();
			const revision = await boundary(f);
			const attempt = await pendingFight(f, status);
			const before = await snapshot(f);
			const response = await exit(f, revision);
			expect(response.statusCode).toBe(409);
			expect(response.json().code).toBe(
				['PREPARED', 'PROCESSING', 'REVIEW'].includes(status) ? 'pending-attempt' : 'completion-review-required'
			);
			expect(await snapshot(f)).toEqual(before);
			expect(await prisma.mtDungeonFightAttempt.findUnique({ where: { id: attempt.id } })).toEqual(attempt);
		}
	);

	it('preserves the PostgreSQL constraint against unknown attempt states', async () => {
		const f = await setup();
		await expect(pendingFight(f, 'unrecognized')).rejects.toThrow('MtDungeonFightAttempt_status_check');
		expect(await prisma.mtDungeonFightAttempt.count()).toBe(0);
		expect(await completion(f)).toBeNull();
	});

	it('accepts a verified receipt, preserves it through removal and refuses malformed evidence', async () => {
		const f = await setup();
		const revision = await boundary(f);
		const attempt = await pendingFight(f, 'COMPLETED');
		const receipt = await prisma.mtDungeonFightReceipt.create({
			data: {
				attemptId: attempt.id,
				token: attempt.token,
				runId: f.run.id,
				userId: f.user.id,
				leaderDinozId: f.leader.id,
				scenarioIndex: 0,
				result: { result: true }
			}
		});
		expect((await exit(f, revision)).json().code).toBe('completion-review-required');
		const verified = await prisma.mtDungeonFightReceipt.update({
			where: { attemptId: receipt.attemptId },
			data: {
				result: {
					result: true,
					goldEarned: 0,
					xpEarned: 0,
					totalHpLost: 0,
					place: f.placeId,
					levelUp: false,
					fighters: [],
					history: [],
					hpLost: [],
					itemsUsed: [],
					dungeonReturn: { leaderDinozId: f.leader.id, mapId: f.cfg.mapId }
				}
			}
		});
		ok(await exit(f, revision));
		expect(await prisma.mtDungeonFightReceipt.findFirst()).toEqual(verified);
	});

	it('does not infer completion from divergent saved discoveries or overwrite them', async () => {
		const f = await setup();
		const saved = await prisma.mtDungeonProgress.create({
			data: { ...f.identity, dungeonId: f.id, stageStates: { mbegin_0: { keys: [true], flags: [1], fog: null } } }
		});
		expect(await checkDungeon(f.user.id, f.leader.id, f.id)).toBe(false);
		const revision = await boundary(f);
		expect((await exit(f, revision)).json().code).toBe('completion-review-required');
		expect(await prisma.mtDungeonProgress.findFirst()).toEqual(saved);
		expect(await completion(f)).toBeNull();
	});

	it.each(['return', 'defeat', 'suspended'] as const)('does not register the %s route as a completion', async mode => {
		const f = await setup('mbegin', { returning: mode === 'return' });
		if (mode === 'return') {
			const revision = await boundary(f, f.session, 'boundary-start');
			expect(ok(await exit(f, revision)).kind).toBe('return');
		} else if (mode === 'defeat') {
			await prisma.dinoz.update({ where: { id: f.leader.id }, data: { life: 0 } });
			expect(ok(await call(f.user, 'POST', f.base + '/defeat/evacuate', { revision: 0 })).evacuated).toBe(true);
		} else {
			const revision = await boundary(f);
			feature.enabled = false;
			expect((await exit(f, revision)).json().code).toBe('monisl-disabled');
			ok(await call(f.user, 'POST', f.base + '/suspended-exit', { revision, runId: f.run.id }));
		}
		expect(await completion(f)).toBeNull();
		expect((await snapshot(f)).run).toBeNull();
	});

	it('archives an uncertain encounter through J7.1 administrative recovery without completion', async () => {
		const f = await setup('mquetz', { returning: true });
		const admin = await createTestUser({ role: 'ADMIN' });
		const point = { x: 147, y: 19, l: 0 };
		const from = [
			{ x: 146, y: 19, l: 0 },
			{ x: 147, y: 18, l: 0 }
		].find(p => f.cfg.map.levels[0]!.table[p.x]?.[p.y])!;
		expect(from).toBeDefined();
		const pending = {
			kind: 'scenario' as const,
			from,
			to: point,
			flag: getMtFlagIndex(f.cfg.map, 0, point.x, point.y),
			itemValue: 0
		};
		await prisma.mtDungeonRun.update({
			where: { id: f.run.id },
			data: mtDungeonRunData({ ...f.session, position: from, locked: true, pending })
		});
		const previous = await pendingFight(f, 'REVIEW');
		await prisma.mtDungeonFightAttempt.update({
			where: { id: previous.id },
			data: { pendingJson: JSON.stringify((await prismaMtDungeonRunRepository.load(f.identity))!.pending) }
		});
		const view = await inspectMtDungeonFightRecovery(admin.id, f.run.id);
		expect(view.attempts[0]).toMatchObject({ canRelease: true });
		await releaseUncertainMtDungeonFight(admin.id, {
			runId: f.run.id,
			attemptId: previous.id,
			fingerprint: view.fingerprint,
			reason: 'J7.3-E test of administrative recovery'
		});
		expect(await prisma.mtDungeonFightRecovery.count({ where: { userId: f.user.id } })).toBe(1);
		expect(await completion(f)).toBeNull();
	});

	it.each([
		['INSERT', 'MonislDungeonCompletion'],
		['UPDATE', 'Dinoz'],
		['DELETE', 'MtDungeonRun']
	] as const)('rolls back the complete settlement after %s on %s', async (event, table) => {
		const f = await setup();
		const revision = await boundary(f);
		const before = await snapshot(f);
		await prisma.$executeRawUnsafe(
			"CREATE FUNCTION j73e_test_abort() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected J7.3-E failure'; END; $$"
		);
		try {
			await prisma.$executeRawUnsafe(
				'CREATE TRIGGER j73e_test_abort AFTER ' +
					event +
					' ON "' +
					table +
					'" FOR EACH ROW EXECUTE FUNCTION j73e_test_abort()'
			);
			expect((await exit(f, revision)).statusCode).toBe(500);
			expect(await snapshot(f)).toEqual(before);
		} finally {
			await prisma.$executeRawUnsafe('DROP FUNCTION j73e_test_abort() CASCADE');
		}
		expect(ok(await exit(f, revision)).kind).toBe('complete');
	});

	it('shows the shortcuts to another eligible Dinoz, leaves the Végétox route open and does not grant the MONISL state', async () => {
		const owner = await createTestUser({ withTutorial: false });
		const first = await setup('mbegin', { owner });
		const other = await createTestDinoz({
			userId: owner.id,
			placeId: PlaceEnum.PORT_MONSTRUEUX,
			canRename: false,
			fight: true
		});
		await prisma.dinozStatus.create({ data: { dinozId: other.id, statusId: DinozStatusId.MONISL } });
		const noAccess = await createTestDinoz({ userId: owner.id, placeId: PlaceEnum.PORT_DE_PRECHE, canRename: false });
		const fiche = (id: number) => call(owner, 'GET', '/api/dinoz/fiche/' + id);
		const move = (id: number, placeId: number) =>
			call(owner, 'PUT', '/api/dinoz/move', { dinozId: id, placeId, autoReequip: false });
		await prisma.secret.create({ data: { key: 'itinerant', value: String(PlaceEnum.DINOVILLE) } });
		const before = ok(await fiche(other.id));
		expect(before.borderPlace).toContain(PlaceEnum.AVANT_POSTE_VEGETOX);
		expect(before.borderPlace).not.toContain(PlaceEnum.AVANT_POSTE_FRUTOX);
		expect((await move(other.id, PlaceEnum.AVANT_POSTE_FRUTOX)).json().code).toBe('missingStatus');
		ok(await move(other.id, PlaceEnum.AVANT_POSTE_VEGETOX));
		await prisma.userItems.create({ data: { userId: owner.id, itemId: Item.POTION_IRMA, quantity: 1 } });
		expect((await call(owner, 'POST', '/api/dinoz/' + other.id + '/irma')).statusCode).toBe(200);
		ok(await move(other.id, PlaceEnum.AVANT_POSTE_FRUTOX));
		await prisma.dinoz.update({ where: { id: other.id }, data: { placeId: PlaceEnum.PORT_MONSTRUEUX, fight: true } });
		ok(await exit(first, await boundary(first)));
		expect(ok(await fiche(other.id)).borderPlace).toContain(PlaceEnum.AVANT_POSTE_FRUTOX);
		const menu = ok(await call(owner, 'GET', '/api/dinoz/menu')) as { id: number; borderPlace: number[] }[];
		expect(menu.find(entry => entry.id === other.id)?.borderPlace).toContain(PlaceEnum.AVANT_POSTE_FRUTOX);
		ok(await move(other.id, PlaceEnum.AVANT_POSTE_FRUTOX));
		expect(ok(await fiche(noAccess.id)).borderPlace).not.toContain(PlaceEnum.GO_TO_MONSTER_ISLAND);
		expect(await prisma.dinozStatus.count({ where: { dinozId: noAccess.id, statusId: DinozStatusId.MONISL } })).toBe(0);

		const temple = await setup('mquetz', { owner });
		await prisma.dinoz.update({ where: { id: other.id }, data: { placeId: PlaceEnum.FORET_KAZE_KAMI, fight: true } });
		expect(ok(await fiche(other.id)).borderPlace).not.toContain(PlaceEnum.RUINES_DE_CUSCOUZ);
		ok(await exit(temple, await boundary(temple)));
		expect(ok(await fiche(other.id)).borderPlace).toContain(PlaceEnum.RUINES_DE_CUSCOUZ);
		expect(await prisma.userScenario.count({ where: { userId: owner.id, scenarioKey: 'monisl' } })).toBe(0);
	});

	it('does not transfer completion on a real market sale and preserves it after reincarnation and deletion', async () => {
		const f = await setup();
		ok(await exit(f, await boundary(f)));
		const done = await completion(f);
		await prisma.ranking.update({ where: { userId: f.user.id }, data: { dinozCount: 1, points: 40, average: 40 } });
		await prisma.dinozSkills.create({ data: { dinozId: f.leader.id, skillId: Skill.REINCARNATION } });
		const reincarnated = await call(f.user, 'PUT', '/api/dinoz/reincarnate/' + f.leader.id, { keepSeed: false });
		expect(reincarnated.statusCode, reincarnated.body).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toMatchObject({ level: 1 });
		expect(await completion(f)).toEqual(done);
		const survivor = await createTestDinoz({ userId: f.user.id });
		expect(await checkDungeon(f.user.id, survivor.id, f.id)).toBe(true);

		await prisma.dinoz.update({
			where: { id: f.leader.id },
			data: { placeId: PlaceEnum.PLACE_DU_MARCHE, canRename: false }
		});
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
		const { id } = ok(
			await call(f.user, 'PUT', '/api/market/', {
				dinozId: f.leader.id,
				total: MARKET_MIN_VALUE,
				items: [],
				ingredients: []
			})
		);
		ok(await call(buyer, 'POST', '/api/market/' + id + '/bid', { value: Math.ceil(MARKET_MIN_VALUE / 1000) }));
		await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
		expect(await expireMarketOffer(id)).toBe(true);
		ok(await call(buyer, 'POST', '/api/market/' + id + '/claim'));
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toMatchObject({ userId: buyer.id });
		expect(await checkDungeon(buyer.id, f.leader.id, f.id)).toBe(false);
		await prisma.dinoz.delete({ where: { id: f.leader.id } });
		expect(await completion(f)).toEqual(done);
		expect(await checkDungeon(f.user.id, survivor.id, f.id)).toBe(true);
	}, 30_000);

	it('reads the completion and its original timestamp in a fresh process', async () => {
		const f = await setup();
		ok(await exit(f, await boundary(f)));
		const before = await completion(f);
		const moduleUrl = (file: string) => JSON.stringify(pathToFileURL(resolve(file)).href);
		const script = [
			'import { assertTestDatabase } from ' + moduleUrl('test/helpers/assert-test-database.ts'),
			'import { prisma } from ' + moduleUrl('src/prisma.ts'),
			'try { await assertTestDatabase();',
			'const data = await prisma.monislDungeonCompletion.findUnique({where:{userId_dungeonId:JSON.parse(process.env.J73E_PROBE)}});',
			'console.log("J73E " + JSON.stringify(data)); } finally { await prisma.$disconnect(); }'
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
			{ env: { ...process.env, J73E_PROBE: JSON.stringify({ userId: f.user.id, dungeonId: f.id }) }, timeout: 15_000 }
		);
		const line = stdout.split(/\r?\n/).find(value => value.startsWith('J73E '));
		expect(line && JSON.parse(line.slice(5))).toEqual(JSON.parse(JSON.stringify(before)));
	}, 25_000);

	it.each(['stepp', 'katak', 'labo'])(
		'maintains the legacy terminal exit for %s without an Island record',
		async id => {
			feature.enabled = false;
			const f = await setup(id);
			expect(ok(await exit(f, await boundary(f)))).toMatchObject({
				kind: 'complete',
				placeId: exterior(archive.definition(id).exit.place)
			});
			expect(await prisma.monislDungeonCompletion.count()).toBe(0);
		}
	);
});
