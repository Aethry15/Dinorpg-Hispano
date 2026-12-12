import {
	MONISL_HINDY_DIALOG_ID as hindy,
	MONISL_MAYINCA_DIALOG_ID as mayinca
} from '@dinorpg/core/models/dialogs/data/monislResearch.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Ingredient } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { MBEGIN_STAGE } from '@dinorpg/core/models/scenarios/data/mbeginScenario.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { selectDialogLink, startDialog } from '../../src/Dialog/Service/dialog.service.js';
import { addStatusToDinoz } from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import { initialMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const flags = vi.hoisted(() => ({ island: true }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return flags.island ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

let server: FastifyInstance;
async function openServer() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}
beforeAll(openServer);
beforeEach(async () => {
	flags.island = true;
	await cleanDatabase();
});
afterAll(async () => server.close());

const stamp = new Date('2026-12-04T12:00:00.000Z');
const expiry = new Date(stamp.getTime() + 4 * 60 * 60 * 1000);
const ready = new Date(expiry.getTime() + 1);
type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; dinozId: number };

async function dinoz(user: User, placeId: PlaceEnum, access = true): Promise<Actor> {
	const dinoz = await createTestDinoz({ userId: user.id, placeId, canRename: false, fight: true });
	if (access) await addStatusToDinoz(dinoz.id, DinozStatusId.MONISL);
	return { user, dinozId: dinoz.id };
}

async function fixture(stage = 0, place = PlaceEnum.FORET_KAZE_KAMI) {
	const user = await createTestUser({ withTutorial: false });
	const actor = await dinoz(user, place);
	await prisma.userScenario.createMany({
		data: [
			{ userId: user.id, scenarioKey: 'mbegin', progression: MBEGIN_STAGE.COMPLETED },
			{
				userId: user.id,
				scenarioKey: 'monisl',
				progression: stage,
				state: {
					...initialMonislScenarioState,
					account: {
						searchStartedAt: '2026-12-03T08:00:00.000Z',
						hotpanConsumedAt: '2026-12-03T08:00:00.000Z',
						mgard1: true,
						mgard2: true
					},
					mbegin: {
						startedAt: '2026-12-03T08:00:00.000Z',
						waitTwoHoursStartedAt: '2026-12-03T08:00:00.000Z',
						waitOneHourStartedAt: '2026-12-03T10:01:00.000Z',
						completedAt: '2026-12-03T11:02:00.000Z',
						xpRecipientDinozId: actor.dinozId,
						xpAwardedAt: '2026-12-03T11:02:00.000Z'
					},
					timers: stage >= 2 ? { mayincaStartedAt: stamp.toISOString() } : {}
				}
			}
		]
	});
	await prisma.monislDungeonCompletion.create({
		data: { userId: user.id, dungeonId: 'mbegin', finalMapId: 'mbegin_0' }
	});
	return actor;
}

function api(user: User, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, payload, headers: { cookie: createAuthCookie(server, user) } });
}

function open(actor: Actor, dialogId: string, now?: Date) {
	return startDialog({ userId: actor.user.id, dinozId: actor.dinozId, dialogId, now });
}

function choose(actor: Actor, response: DialogPhaseResponse, linkId: string, now?: Date) {
	const link = response.links.find(entry => entry.id === linkId);
	if (!link?.sequenceProof) throw Error('Missing signed choice ' + linkId);
	return selectDialogLink({
		userId: actor.user.id,
		dinozId: actor.dinozId,
		dialogId: response.dialogId,
		phaseId: response.phaseId,
		linkId,
		sequenceProof: link.sequenceProof,
		now
	});
}

async function walk(actor: Actor, initial: DialogPhaseResponse, links: readonly string[], now?: Date) {
	let current = initial;
	for (const link of links) current = await choose(actor, current, link, now);
	return current;
}

const partnership = (actor: Actor, first: DialogPhaseResponse) =>
	walk(actor, first, ['who', 'what', 'where', 'cuz', 'treasures', 'askProposal', 'askDetails']);
const inscriptions = async (actor: Actor, now: Date) =>
	walk(actor, await open(actor, mayinca, now), ['speak', 'repeat', 'respond', 'understand', 'requestTranslation'], now);
const payment = async (actor: Actor, now: Date) =>
	walk(actor, await open(actor, mayinca, now), ['ackTranslation', 'askFees', 'askAntiques'], now);

const scenario = (actor: Actor) =>
	prisma.userScenario.findUniqueOrThrow({
		where: { scenarioKey_userId: { userId: actor.user.id, scenarioKey: 'monisl' } }
	});

const inventory = (actor: Actor, ingredientId: Ingredient) =>
	prisma.userIngredients.findUniqueOrThrow({
		where: { ingredientId_userId: { userId: actor.user.id, ingredientId } }
	});

function give(actor: Actor, ingredientId: Ingredient, quantity = 2) {
	return prisma.userIngredients.create({ data: { userId: actor.user.id, ingredientId, quantity } });
}

it('requires a signed Hindy sequence and unlocks the real Quetzaco entry only after the return', async () => {
	const a = await fixture();
	const first = await open(a, hindy);
	expect(first.pnj).toMatchObject({ gfx: 'indiana', image: true });
	const intro = await partnership(a, first);
	expect((await scenario(a)).progression).toBe(0);
	await expect(
		selectDialogLink({
			userId: a.user.id,
			dinozId: a.dinozId,
			dialogId: hindy,
			phaseId: 'partnership',
			linkId: 'accept',
			sequenceProof: first.links[0].sequenceProof
		})
	).rejects.toThrow();
	const other = await dinoz(a.user, PlaceEnum.FORET_KAZE_KAMI);
	await expect(choose(other, intro, 'accept')).rejects.toThrow();
	expect((await choose(a, intro, 'accept')).phaseId).toBe('mayincaRoute');
	expect((await scenario(a)).progression).toBe(1);

	const destination = '/api/dungeon/mt/start';
	const before = await api(a.user, 'POST', destination, { leaderDinozId: a.dinozId });
	expect(before.statusCode).toBeGreaterThanOrEqual(400);
	await prisma.dinoz.update({ where: { id: a.dinozId }, data: { placeId: PlaceEnum.UNIVERSITE } });
	const university = await inscriptions(a, stamp);
	expect(university.pnj).toMatchObject({ gfx: 'mayinca', image: true });
	await choose(a, university, 'inscriptions', stamp);
	await give(a, Ingredient.VIEIL_ANNEAU_PRECIEUX, 1);
	const artifacts = await payment(a, ready);
	const decoded = await choose(a, artifacts, 'art1', ready);
	expect(decoded.phaseId).toBe('decoded');
	expect(
		(
			await walk(
				a,
				decoded,
				['continueResearch', 'askDaughter', 'askTreasure', 'listenLegend', 'askCurse', 'thankMayinca'],
				ready
			)
		).phaseId
	).toBe('mayincaFarewell');
	await prisma.dinoz.update({ where: { id: a.dinozId }, data: { placeId: PlaceEnum.FORET_KAZE_KAMI } });
	expect((await walk(a, await open(a, hindy), ['listenReturn', 'showTranslation', 'headOut', 'follow'])).phaseId).toBe(
		'temple'
	);
	expect((await scenario(a)).progression).toBe(4);
	const entry = await api(a.user, 'POST', destination, { leaderDinozId: a.dinozId });
	expect(entry.statusCode, entry.body).toBe(201);
	expect(await prisma.mtDungeonRun.findFirst({ where: { userId: a.user.id } })).toMatchObject({ mapId: 'mquetz_0' });
	expect((await scenario(a)).progression).toBe(4);
});

it('enforces strictly more than four hours and keeps the original timer across a fresh server', async () => {
	const a = await fixture(1, PlaceEnum.UNIVERSITE);
	const university = await inscriptions(a, stamp);
	const first = await choose(a, university, 'inscriptions', stamp);
	expect(first.contextualObjective?.remainingWaitMs).toBe(4 * 60 * 60 * 1000);
	const before = await scenario(a);
	await choose(a, university, 'inscriptions', new Date(stamp.getTime() + 1000));
	await server.close();
	await prisma.$disconnect();
	await openServer();
	expect((await open(a, mayinca, new Date(expiry.getTime() - 1))).contextualObjective?.remainingWaitMs).toBe(1);
	const exact = await open(a, mayinca, expiry);
	expect(exact.contextualObjective?.remainingWaitMs).toBe(0);
	expect(exact.links.map(link => link.id)).toEqual(['refresh']);
	expect((await payment(a, ready)).phaseId).toBe('noArtifacts');
	expect(await scenario(a)).toEqual(before);
});

it.each([
	['art1', Ingredient.VIEIL_ANNEAU_PRECIEUX],
	['art2', Ingredient.CALICE_CISELE],
	['art3', Ingredient.COLLIER_KARAT]
] as const)('consumes %s once, even with competing requests from eligible Dinoz', async (key, id) => {
	const a = await fixture(2, PlaceEnum.UNIVERSITE);
	const b = await dinoz(a.user, PlaceEnum.UNIVERSITE);
	await give(a, id);
	const [one, two] = await Promise.all([payment(a, ready), payment(b, ready)]);
	const results = await Promise.all([choose(a, one, key, ready), choose(b, two, key, ready)]);
	expect(results.map(response => response.phaseId)).toEqual(['decoded', 'decoded']);
	expect((await inventory(a, id)).quantity).toBe(1);
	expect((await scenario(a)).progression).toBe(3);
});

it.each([
	['art', Ingredient.SILEX_TAILLE],
	['artu', Ingredient.FRAGMENT_DE_TEXTE_ANCIEN]
] as const)('consumes %s on an explicit selection, retains stage 2 and deduplicates the proof', async (key, id) => {
	const a = await fixture(2, PlaceEnum.UNIVERSITE);
	await give(a, id);
	const available = await payment(a, ready);
	const timers = (await scenario(a)).state;
	const outcomes = await Promise.all([choose(a, available, key, ready), choose(a, available, key, ready)]);
	expect(outcomes.map(outcome => outcome.phaseId)).toEqual(['rejectedArtifact', 'rejectedArtifact']);
	expect((await inventory(a, id)).quantity).toBe(1);
	expect(await scenario(a)).toMatchObject({ progression: 2, state: { timers: (timers as { timers: object }).timers } });
	const then = new Date(ready.getTime() + 1);
	const again = await payment(a, then);
	expect((await choose(a, again, key, then)).phaseId).toBe('rejectedArtifact');
	expect((await inventory(a, id)).quantity).toBe(0);
});

it('rolls back an attempted advancement after inventory runs out and keeps accounts independent', async () => {
	const a = await fixture(2, PlaceEnum.UNIVERSITE);
	const b = await fixture(2, PlaceEnum.UNIVERSITE);
	const id = Ingredient.CALICE_CISELE;
	await give(a, id, 1);
	await give(b, id, 1);
	const offer = await payment(a, ready);
	await expect(choose(b, offer, 'art2', ready)).rejects.toThrow();
	await prisma.userIngredients.updateMany({ where: { userId: a.user.id, ingredientId: id }, data: { quantity: 0 } });
	const before = await scenario(a);
	await expect(choose(a, offer, 'art2', ready)).rejects.toThrow('notEnoughIngredients');
	expect(await scenario(a)).toEqual(before);
	expect((await inventory(b, id)).quantity).toBe(1);
	expect((await scenario(b)).progression).toBe(2);
});

it('checks the interruptor, Cloacas completion and current individual access on every entry point', async () => {
	const a = await fixture();
	const withoutAccess = await dinoz(a.user, PlaceEnum.FORET_KAZE_KAMI, false);
	await expect(open(withoutAccess, hindy)).rejects.toThrow();
	const misplaced = await dinoz(a.user, PlaceEnum.UNIVERSITE);
	await expect(open(misplaced, hindy)).rejects.toThrow();
	const intro = await partnership(a, await open(a, hindy));
	flags.island = false;
	await expect(choose(a, intro, 'accept')).rejects.toThrow();
	const list = await api(a.user, 'GET', '/api/dialog/?dinozId=' + a.dinozId);
	expect(list.statusCode, list.body).toBe(200);
	expect(list.body).not.toContain(hindy);
	flags.island = true;
	await prisma.monislDungeonCompletion.deleteMany({ where: { userId: a.user.id } });
	await expect(choose(a, intro, 'accept')).rejects.toThrow();
	expect((await scenario(a)).progression).toBe(0);
});

it('keeps individual access after real market transfer without moving progress or old proofs', async () => {
	const a = await fixture();
	const b = await createTestUser({ withTutorial: false });
	const proof = await partnership(a, await open(a, hindy));
	await prisma.dinoz.update({ where: { id: a.dinozId }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
	await dinoz(b, PlaceEnum.PLACE_DU_MARCHE, false);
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
	const sale = await api(a.user, 'PUT', '/api/market/', {
		dinozId: a.dinozId,
		total: MARKET_MIN_VALUE,
		items: [],
		ingredients: []
	});
	expect(sale.statusCode, sale.body).toBe(200);
	const id = sale.json().id as number;
	const bid = await api(b, 'POST', '/api/market/' + id + '/bid', { value: Math.ceil(MARKET_MIN_VALUE / 1000) });
	expect(bid.statusCode, bid.body).toBe(200);
	await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
	expect(await expireMarketOffer(id)).toBe(true);
	const claim = await api(b, 'POST', '/api/market/' + id + '/claim');
	expect(claim.statusCode, claim.body).toBe(200);
	expect(await prisma.dinozStatus.count({ where: { dinozId: a.dinozId, statusId: DinozStatusId.MONISL } })).toBe(1);
	await prisma.dinoz.update({ where: { id: a.dinozId }, data: { placeId: PlaceEnum.FORET_KAZE_KAMI } });
	await expect(open({ user: b, dinozId: a.dinozId }, hindy)).rejects.toThrow();
	await expect(choose({ user: b, dinozId: a.dinozId }, proof, 'accept')).rejects.toThrow();
	expect(await prisma.userScenario.count({ where: { userId: b.id, scenarioKey: 'monisl' } })).toBe(0);
	expect((await scenario(a)).progression).toBe(0);
});
