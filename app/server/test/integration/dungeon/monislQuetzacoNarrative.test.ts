import { MONISL_HINDY_CUSCOUZ_DIALOG_ID as hindy } from '@dinorpg/core/models/dialogs/data/monislResearch.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { applyMtDungeonCommandBatch } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import {
	mtDungeonRunData,
	prismaMtDungeonRunRepository
} from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { loadMtDungeonProgress } from '../../../src/Dungeon/Service/mtDungeonProgress.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { expireMarketOffer } from '../../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../../src/prisma.js';
import * as scenarioState from '../../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../../src/server.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const flags = vi.hoisted(() => ({ enabled: true }));
vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return flags.enabled ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const forest = PlaceEnum.FORET_KAZE_KAMI;
const ruins = PlaceEnum.RUINES_DE_CUSCOUZ;
const access = DinozStatusId.MONISL;
const archive = getMtDungeonArchive();
const temple = archive.configuration('mquetz_0');
type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; dinozId: number };
type Point = { x: number; y: number; l: number };
let server: FastifyInstance;

async function openServer() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}
beforeAll(openServer);
beforeEach(async () => {
	flags.enabled = true;
	await cleanDatabase();
});
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

async function dinoz(user: User, placeId: PlaceEnum, hasAccess = true, leaderId: number | null = null) {
	const d = await createTestDinoz({
		userId: user.id,
		placeId,
		canRename: false,
		level: 60,
		life: 2_000,
		maxLife: 2_000,
		nbrUpFire: 600,
		remaining: 100,
		fight: true
	});
	if (leaderId !== null) await prisma.dinoz.update({ where: { id: d.id }, data: { leaderId } });
	if (hasAccess) await prisma.dinozStatus.create({ data: { dinozId: d.id, statusId: access } });
	return { user, dinozId: d.id };
}

async function fixture(progression = 4, placeId = forest) {
	const user = await createTestUser({ withTutorial: false });
	await prisma.userScenario.create({
		data: {
			userId: user.id,
			scenarioKey: 'monisl',
			progression,
			state: scenarioState.initialMonislScenarioState
		}
	});
	return dinoz(user, placeId);
}

function api(user: User, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, payload, headers: { cookie: createAuthCookie(server, user) } });
}

type Response = Awaited<ReturnType<typeof api>>;
function json<T = Record<string, unknown>>(response: Response, expected = 200): T {
	expect(response.statusCode, response.body).toBe(expected);
	return response.json<T>();
}

const dungeon = (actor: Actor, route: string, body: InjectOptions['payload']) =>
	api(actor.user, 'POST', `/api/dungeon/mt/${actor.dinozId}/${route}`, body);
const start = (actor: Actor) => api(actor.user, 'POST', '/api/dungeon/mt/start', { leaderDinozId: actor.dinozId });
const story = (actor: Actor) =>
	prisma.userScenario.findUniqueOrThrow({
		where: { scenarioKey_userId: { userId: actor.user.id, scenarioKey: 'monisl' } }
	});
const completed = (actor: Actor) =>
	prisma.monislDungeonCompletion.findUnique({
		where: { userId_dungeonId: { userId: actor.user.id, dungeonId: 'mquetz' } }
	});
const identity = (a: Actor) => ({ userId: a.user.id, leaderDinozId: a.dinozId });
const session = (a: Actor) => prismaMtDungeonRunRepository.load(identity(a));
const opening = (actor: Actor) => api(actor.user, 'POST', `/api/dialog/${hindy}/start?dinozId=${actor.dinozId}`);
const available = (actor: Actor) => api(actor.user, 'GET', `/api/dialog/?dinozId=${actor.dinozId}`);

function choose(actor: Actor, phase: DialogPhaseResponse, choice: string) {
	const sequenceProof = phase.links.find(link => link.id === choice)?.sequenceProof;
	return api(actor.user, 'POST', `/api/dialog/${hindy}/links/${choice}?dinozId=${actor.dinozId}`, {
		phaseId: phase.phaseId,
		sequenceProof
	});
}

async function reachHindyDecision(a: Actor) {
	const first = json<DialogPhaseResponse>(await opening(a));
	expect(first.phaseId).toBe('ruins');
	expect(first.pnj).toMatchObject({ gfx: 'indiana', image: true });
	const second = json<DialogPhaseResponse>(await choose(a, first, 'askWhereRuins'));
	expect(second.phaseId).toBe('oldCapital');
	const third = json<DialogPhaseResponse>(await choose(a, second, 'askNextRuins'));
	expect(third.phaseId).toBe('searchRuins');
	return third;
}

function prepareCompletion(a: Actor) {
	return prisma.monislDungeonCompletion.create({
		data: {
			userId: a.user.id,
			dungeonId: 'mquetz',
			finalMapId: 'mquetz_0'
		}
	});
}

// This bridge test shortens walking only. All keys, scenario flags, receipts and the
// permanent completion in its successful expedition are earned by the real routes.
async function approach(a: Actor, destination: Point) {
	const state = await session(a);
	if (!state || state.pending) throw Error('Missing or pending Quetzaco session');
	for (const [dx, dy] of [
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1]
	] as const) {
		const position = { x: destination.x - dx, y: destination.y - dy, l: destination.l };
		if (!temple.map.levels[position.l]?.table[position.x]?.[position.y]) continue;
		const prepared = { ...state, position };
		const command = { ...position, dx, dy, dl: 0 };
		const preview = applyMtDungeonCommandBatch(temple, prepared, [command]);
		if (!preview.ok) continue;
		const target = preview.pending?.to ?? preview.session.position;
		if (target.x !== destination.x || target.y !== destination.y) continue;
		await prisma.mtDungeonRun.updateMany({ where: identity(a), data: mtDungeonRunData(prepared) });
		return json<{ session: { revision: number; pending: { kind: string } | null } }>(
			await dungeon(a, 'commands', { revision: state.revision, commands: [command] })
		).session;
	}
	throw Error('Original tile has no valid approach');
}

async function boundary(a: Actor, kind: 'return' | 'complete') {
	const state = await session(a);
	if (!state) throw Error('Missing Quetzaco session');
	const position = kind === 'return' ? temple.map.start : temple.map.exit;
	const prepared = { ...state, position };
	await prisma.mtDungeonRun.updateMany({ where: identity(a), data: mtDungeonRunData(prepared) });
	for (const dl of [-1, 1]) {
		const command = { ...position, dx: 0, dy: 0, dl };
		const step = applyMtDungeonCommandBatch(temple, prepared, [command]);
		if (!step.ok || step.session.pending?.kind !== (kind === 'return' ? 'boundary-start' : 'boundary-exit')) continue;
		return json<{ session: { revision: number } }>(
			await dungeon(a, 'commands', { revision: state.revision, commands: [command] })
		).session.revision;
	}
	throw Error('Missing original boundary');
}

const itemsOnMap = temple.map.levels.flatMap((floor, l) =>
	floor.rooms.flatMap(({ item }) => (item ? [{ ...item, l }] : []))
);
const wallet = (a: Actor) => prisma.userWallet.findMany({ where: { userId: a.user.id }, orderBy: { type: 'asc' } });

it('runs the real Quetzaco entry, six encounters, keys, scroll and exit before one signed 4→5 advance', async () => {
	const a = await fixture();
	const b = await dinoz(a.user, forest, true, a.dinozId);
	const members = [a.dinozId, b.dinozId];
	const refill = () => prisma.dinoz.updateMany({ where: { id: { in: members } }, data: { fight: true, life: 2_000 } });
	json(await start(a), 201);
	expect(await completed(a)).toBeNull();
	expect(await session(a)).toMatchObject({ mapId: 'mquetz_0', position: temple.map.start, flags: [], keys: [] });
	const rooms = new Map(itemsOnMap.filter(item => item.kind === 'IScenario').map(item => [item.value, item]));
	for (const index of [0, 1, 2, 3, 6, 7, 4]) {
		await refill();
		const touch = await approach(a, rooms.get(index)!);
		expect(touch.pending?.kind).toBe('scenario');
		if (index === 4) {
			expect(json(await dungeon(a, 'scenario/resolve', { revision: touch.revision, lang: 'es' }))).toMatchObject({
				reward: { type: 'none' }
			});
			continue;
		}
		const fight = json<{ token: string }>(await dungeon(a, 'fight/prepare', { revision: touch.revision }));
		const result = json<FightResult>(await dungeon(a, 'fight/resolve', fight));
		expect(result).toMatchObject({ result: true, goldEarned: 0 });
		expect(result.fighters.filter(fighter => !fighter.attacker)).toEqual(
			Array.from({ length: index < 4 ? 1 : 3 }, () =>
				expect.objectContaining({ type: FighterType.MONSTER, name: 'singmu' })
			)
		);
	}
	for (const key of itemsOnMap.filter(item => item.kind === 'IKey')) await approach(a, key);
	await refill();
	expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: a.user.id } })).toBe(6);
	expect(
		await prisma.dinozStatus.count({
			where: {
				dinozId: { in: members },
				statusId: DinozStatusId.CUSCOUZ_MALEDICTION
			}
		})
	).toBe(0);
	expect(await completed(a)).toBeNull();
	const before = await wallet(a);
	const discovered = await session(a);
	const revision = await boundary(a, 'complete');
	expect(json(await dungeon(a, 'world/exit', { revision, lang: 'es' }))).toMatchObject({
		kind: 'complete',
		placeId: ruins
	});
	expect(json(await dungeon(a, 'world/exit', { revision, lang: 'es' }), 404)).toMatchObject({ code: 'not-found' });
	expect(await completed(a)).toMatchObject({ finalMapId: 'mquetz_0' });
	expect(await session(a)).toBeNull();
	expect(await loadMtDungeonProgress(identity(a), 'mquetz_0', id => archive.configuration(id))).toMatchObject({
		mquetz_0: { flags: discovered?.flags, keys: discovered?.keys }
	});
	expect(await prisma.dinoz.count({ where: { id: { in: members }, placeId: ruins } })).toBe(2);
	expect(await wallet(a)).toEqual(before);
	expect(await prisma.monislDungeonChestClaim.count({ where: { userId: a.user.id } })).toBe(0);
	expect(await prisma.monislDungeonGoldReserve.count({ where: { userId: a.user.id } })).toBe(0);
	expect((await story(a)).progression).toBe(4);
	json(await start(a), 403);

	const [one, two] = await Promise.all([reachHindyDecision(a), reachHindyDecision(b)]);
	const simultaneous = await Promise.all([choose(a, one, 'enterRuins'), choose(b, two, 'enterRuins')]);
	for (const response of simultaneous) expect(json<DialogPhaseResponse>(response).phaseId).toBe('cuzcusEntrance');
	const advanced = await story(a);
	expect(advanced).toMatchObject({
		progression: 5,
		state: {
			operations: [expect.objectContaining({ operationId: 'j9-hindy-cuzcus', expectedStage: 4, targetStage: 5 })]
		}
	});
	await server.close();
	await prisma.$disconnect();
	await openServer();
	expect(json<DialogPhaseResponse>(await choose(a, one, 'enterRuins')).phaseId).toBe('cuzcusEntrance');
	expect((await opening(a)).statusCode).toBe(409);
	expect(await story(a)).toEqual(advanced);
	expect(await wallet(a)).toEqual(before);
	json(await start(a), 201);
	expect(await session(a)).toMatchObject({ mapId: 'mcuzco_0' });
});

it('checks account stage, ownership, availability, individual access of the group and suspension at entry', async () => {
	const a = await fixture(3);
	const b = await fixture();
	json(await start(a), 403);
	json(await start({ user: b.user, dinozId: a.dinozId }), 403);
	const follower = await dinoz(b.user, forest, false, b.dinozId);
	json(await start(b), 403);
	await prisma.dinozStatus.create({ data: { dinozId: follower.dinozId, statusId: access } });
	await prisma.dinoz.update({ where: { id: follower.dinozId }, data: { fight: false } });
	json(await start(b), 403);
	await prisma.dinoz.update({ where: { id: follower.dinozId }, data: { fight: true } });
	flags.enabled = false;
	expect(json(await start(b), 403)).toMatchObject({ code: 'monisl-disabled' });
	expect(await completed(b)).toBeNull();
});

it.each(['return', 'defeat', 'incomplete'] as const)('does not grant Quetzaco completion for %s', async mode => {
	const a = await fixture();
	json(await start(a), 201);
	if (mode === 'defeat') {
		await prisma.dinoz.update({ where: { id: a.dinozId }, data: { life: 0 } });
		expect(json(await dungeon(a, 'defeat/evacuate', { revision: 0 }))).toMatchObject({ evacuated: true });
	} else {
		const revision = await boundary(a, mode === 'return' ? 'return' : 'complete');
		expect(json(await dungeon(a, 'world/exit', { revision, lang: 'es' }), mode === 'return' ? 200 : 409)).toMatchObject(
			mode === 'return' ? { kind: 'return', placeId: forest } : { code: 'completion-requirements' }
		);
	}
	expect(await completed(a)).toBeNull();
	expect((await story(a)).progression).toBe(4);
});

it('preserves the real alternative route from the Elite camp and blocks Hindy without the account completion', async () => {
	const a = await fixture(4, PlaceEnum.CAMP_D_ELITE);
	const move = await api(a.user, 'PUT', '/api/dinoz/move', { dinozId: a.dinozId, placeId: ruins, autoReequip: false });
	expect(move.statusCode, move.body).toBe(200);
	expect(await prisma.dinoz.findUnique({ where: { id: a.dinozId } })).toMatchObject({ placeId: ruins });
	expect((await available(a)).body).not.toContain(hindy);
	expect((await opening(a)).statusCode).toBe(409);
	expect(await completed(a)).toBeNull();
	json(await start(a), 403);
	expect((await story(a)).progression).toBe(4);
});

it('rejects forged, borrowed and suspended choices and rolls back a write failure with no extra rewards', async () => {
	const a = await fixture(4, ruins);
	const b = await fixture(4, ruins);
	await prepareCompletion(a);
	const phase = await reachHindyDecision(a);
	await prepareCompletion(b);
	expect((await choose(b, phase, 'enterRuins')).statusCode).toBeGreaterThanOrEqual(400);
	expect((await choose(a, { ...phase, links: [] }, 'enterRuins')).statusCode).toBeGreaterThanOrEqual(400);
	flags.enabled = false;
	expect((await choose(a, phase, 'enterRuins')).statusCode).toBe(409);
	flags.enabled = true;
	const before = await story(a);
	const wealth = await wallet(a);
	const advance = scenarioState.transitionMonislScenarioTx;
	const failure = vi.spyOn(scenarioState, 'transitionMonislScenarioTx').mockImplementationOnce(async (...args) => {
		await advance(...args);
		throw Error('Injected J9 failure after progression write');
	});
	try {
		expect((await choose(a, phase, 'enterRuins')).statusCode).toBe(500);
	} finally {
		failure.mockRestore();
	}
	expect(await story(a)).toEqual(before);
	expect((await story(b)).progression).toBe(4);
	expect(await wallet(a)).toEqual(wealth);
	expect(json<DialogPhaseResponse>(await choose(a, phase, 'enterRuins')).phaseId).toBe('cuzcusEntrance');
});

it('does not transfer Quetzaco completion or previously signed Hindy choices on a real sale', async () => {
	const a = await fixture(4, ruins);
	const b = await fixture(4, PlaceEnum.PLACE_DU_MARCHE);
	await prepareCompletion(a);
	const phase = await reachHindyDecision(a);
	await prisma.dinoz.update({ where: { id: a.dinozId }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
	await prisma.jobDefinition.create({
		data: {
			key: MARKET_EXPIRATION_JOB_KEY,
			name: 'Market expiration',
			type: 'INTERVAL',
			timezone: 'UTC',
			lockTimeoutS: 30,
			enabled: true
		}
	});
	const { id } = json<{ id: number }>(
		await api(a.user, 'PUT', '/api/market/', {
			dinozId: a.dinozId,
			total: MARKET_MIN_VALUE,
			items: [],
			ingredients: []
		})
	);
	json(await api(b.user, 'POST', `/api/market/${id}/bid`, { value: Math.ceil(MARKET_MIN_VALUE / 1000) }));
	await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1_000) } });
	expect(await expireMarketOffer(id)).toBe(true);
	json(await api(b.user, 'POST', `/api/market/${id}/claim`));
	await prisma.dinoz.update({ where: { id: a.dinozId }, data: { placeId: ruins } });
	const purchased = { user: b.user, dinozId: a.dinozId };
	expect(await prisma.dinozStatus.count({ where: { dinozId: purchased.dinozId, statusId: access } })).toBe(1);
	expect((await opening(purchased)).statusCode).toBe(409);
	expect((await choose(purchased, phase, 'enterRuins')).statusCode).toBe(409);
	expect(await completed(b)).toBeNull();
	expect(await completed(a)).toMatchObject({ finalMapId: 'mquetz_0' });
	expect((await story(a)).progression).toBe(4);
	expect((await story(b)).progression).toBe(4);
});
