import type { MonislWarDialogId } from '@dinorpg/core/models/dialogs/data/monislWar.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import * as fights from '../../src/Fight/Service/fight.service.js';
import { prisma } from '../../src/prisma.js';
import {
	initialMonislScenarioState,
	readMonislScenarioState
} from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const features = vi.hoisted(() => ({ monisl: true }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return features.monisl ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const frutox = 'monisl_frutox_palace';
const grotox = 'monisl_grotox_challenge';
const treaty = 'monisl_grotox_treaty';
const hindy = 'monisl_hindy_passage';
const camp = 'monisl_elite_guard';
const vegetox = 'monisl_vegetox_palace';
const frutoxPalace = PlaceEnum.PALAIS_DU_GROTOX;
const vegetoxPalace = PlaceEnum.PALAIX_D_ANTRAXOV;
const ruins = PlaceEnum.RUINES_DE_CUSCOUZ;
const elite = PlaceEnum.CAMP_D_ELITE;
const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const hour = 60 * 60 * 1000;
const clockStart = new Date('2026-12-05T15:30:00Z').getTime();
const strong = { level: 30, life: 2_000, maxLife: 2_000, nbrUpFire: 600 };

type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; id: number };
let server: FastifyInstance;
async function openServer() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}
beforeAll(openServer);
beforeEach(async () => {
	features.monisl = true;
	await cleanDatabase();
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(clockStart);
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

async function actor(user: User, placeId: PlaceEnum, statuses = [DinozStatusId.MONISL, curse]): Promise<Actor> {
	const dinoz = await createTestDinoz({
		userId: user.id,
		placeId,
		canRename: false,
		fight: true,
		remaining: 100,
		...strong
	});
	await prisma.dinozStatus.createMany({ data: statuses.map(statusId => ({ dinozId: dinoz.id, statusId })) });
	return { user, id: dinoz.id };
}

async function story(progression = 5, place = frutoxPalace, completed = true) {
	const user = await createTestUser({ withTutorial: false });
	await prisma.userScenario.create({
		data: { userId: user.id, scenarioKey: 'monisl', progression, state: initialMonislScenarioState }
	});
	if (completed) {
		await prisma.monislDungeonCompletion.createMany({
			data: [
				{ userId: user.id, dungeonId: 'mquetz', finalMapId: 'mquetz_0' },
				{ userId: user.id, dungeonId: 'mcuzco', finalMapId: 'mcuzco_2' }
			]
		});
	}
	return actor(user, place);
}

function call(a: Actor, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, payload, headers: { cookie: createAuthCookie(server, a.user) } });
}

type Response = Awaited<ReturnType<typeof call>>;
function json<T = Record<string, unknown>>(response: Response, status = 200): T {
	expect(response.statusCode, response.body).toBe(status);
	return response.json<T>();
}

const open = (a: Actor, id: MonislWarDialogId) => call(a, 'POST', `/api/dialog/${id}/start?dinozId=${a.id}`);
const first = async (a: Actor, id: MonislWarDialogId) => json<DialogPhaseResponse>(await open(a, id));
function link(a: Actor, p: DialogPhaseResponse, id: string, source = p) {
	return call(a, 'POST', `/api/dialog/${p.dialogId}/links/${id}?dinozId=${a.id}`, {
		phaseId: p.phaseId,
		sequenceProof: source.links.find(option => option.id === id)?.sequenceProof
	});
}
const select = async (a: Actor, p: DialogPhaseResponse, id: string) => json<DialogPhaseResponse>(await link(a, p, id));
const fight = (a: Actor, p: DialogPhaseResponse, proof = p.actions.fightProof) =>
	call(a, 'PUT', '/api/fight/dialog', { dinozId: a.id, dialogId: p.dialogId, phaseId: p.phaseId, fightProof: proof });
const snapshot = (a: Actor) => readMonislScenarioState(prisma, a.user.id);
const dinoz = (a: Actor) =>
	prisma.dinoz.findUniqueOrThrow({ where: { id: a.id }, include: { items: true, status: true } });
const wallet = (a: Actor) =>
	prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: a.user.id, type: 'GOLD' } } });
const equip = (a: Actor, itemId: Item, equip = true) =>
	call(a, 'PUT', '/api/inventory/equip/' + a.id, { itemId, equip });
async function move(a: Actor, placeId: PlaceEnum) {
	// Ordinary travel can spend the action in a random encounter. Restore only that fixture action.
	await prisma.dinoz.updateMany({ where: { id: a.id, fight: false }, data: { fight: true } });
	const response = await call(a, 'PUT', '/api/dinoz/move', { dinozId: a.id, placeId, autoReequip: false });
	if (response.statusCode === 200) expect(await dinoz(a)).toMatchObject({ placeId });
	return response;
}

async function grotoxFight(a: Actor) {
	let p = await first(a, grotox);
	for (const id of ['tablet', 'euh', 'fight']) p = await select(a, p, id);
	expect(p.actions).toMatchObject({ startFight: 'fight', fightProof: expect.any(String) });
	return p;
}

it('links 5 to 12 through the real dialogues, Grotox, shop, equipment and passage routes', async () => {
	const a = await story();
	// Keep incidental encounters from defeating the travelling actor before the narrative assertions.
	await prisma.dinoz.update({
		where: { id: a.id },
		data: { life: 100_000, maxLife: 100_500, nbrUpWood: 600, nbrUpWater: 600, nbrUpLightning: 600, nbrUpAir: 600 }
	});
	const otherDinoz = await actor(a.user, frutoxPalace);
	const noCurse = await actor(a.user, frutoxPalace, [DinozStatusId.MONISL]);
	const initial = await snapshot(a);
	expect((await first(noCurse, frutox)).phaseId).toBe('refused');
	expect(await snapshot(a)).toEqual(initial);
	const p5 = await first(a, frutox);
	expect((await link(otherDinoz, p5, 'yes')).statusCode).toBeGreaterThanOrEqual(400);
	const [startWait, retryWait] = await Promise.all([link(a, p5, 'yes'), link(a, p5, 'yes')]);
	for (const result of [startWait, retryWait])
		expect(json(result)).toMatchObject({ phaseId: 'yes', contextualObjective: { remainingWaitMs: 20 * hour } });
	const at6 = await snapshot(a);
	expect(at6).toMatchObject({
		progression: 6,
		state: { timers: { frutoxStartedAt: new Date(clockStart).toISOString() } }
	});
	vi.setSystemTime(clockStart + 20 * hour);
	expect((await first(otherDinoz, frutox)).links.map(item => item.id)).toEqual(['yes']);
	expect(await snapshot(a)).toEqual(at6);
	await server.close();
	await openServer();
	vi.setSystemTime(clockStart + 20 * hour + 1);
	const ready = await first(otherDinoz, frutox);
	expect((await select(otherDinoz, ready, 'go')).phaseId).toBe('go');
	expect((await snapshot(a)).progression).toBe(7);
	expect((await select(otherDinoz, ready, 'go')).phaseId).toBe('go');

	const fightPhase = await grotoxFight(a);
	const beforeCombat = await wallet(a);
	const [combat, replay] = await Promise.all([fight(a, fightPhase), fight(a, fightPhase)]);
	const result = json<FightResult>(combat);
	expect(json(replay)).toEqual(result);
	expect(result).toMatchObject({ result: true, goldEarned: 0, xpEarned: 80 });
	expect(result.itemWon).toBeUndefined();
	expect(
		result.fighters
			.filter(f => !f.attacker)
			.map(f => f.name)
			.sort()
	).toEqual(['frking', 'frutox', 'frutox', 'frutox']);
	const king = result.fighters.find(f => f.name === 'frking');
	expect(result.history).not.toContainEqual(
		expect.objectContaining({ action: 'death', fighter: expect.objectContaining({ id: king?.id }) })
	);
	expect(await wallet(a)).toEqual(beforeCombat);
	expect((await snapshot(a)).progression).toBe(8);
	expect((await open(a, grotox)).statusCode).toBe(409);
	expect(await prisma.directFightReceipt.count({ where: { userId: a.user.id } })).toBe(1);
	await server.close();
	await openServer();
	vi.setSystemTime(clockStart + 20 * hour + 16 * 60_000);
	expect(json(await fight(a, fightPhase))).toEqual(result);
	vi.setSystemTime(clockStart + 20 * hour + 1);

	let p = await first(a, treaty);
	for (const id of ['next', 'next2', 'how']) p = await select(a, p, id);
	expect((await snapshot(a)).progression).toBe(9);
	json(await move(a, PlaceEnum.FORET_KAZE_KAMI));
	json(await move(a, ruins));
	expect((await move(a, elite)).statusCode).toBeGreaterThanOrEqual(400);
	p = await select(a, await first(a, hindy), 'next');
	await select(a, p, 'next2');
	const at10 = await snapshot(a);
	expect(at10.progression).toBe(10);
	await select(a, p, 'next2');
	expect(await snapshot(a)).toEqual(at10);
	json(await move(a, elite));
	expect((await first(a, camp)).links.map(option => option.id)).toEqual(['flee', 'fight']);
	expect((await select(a, await first(a, camp), 'flee')).actions).toEqual({});
	const campBefore = await dinoz(a);
	expect(json(await fight(a, await select(a, await first(a, camp), 'fight')))).toMatchObject({
		result: false,
		xpEarned: 0,
		goldEarned: 0
	});
	expect(await dinoz(a)).toEqual(campBefore);

	await prisma.userWallet.update({
		where: { userId_type: { userId: a.user.id, type: 'GOLD' } },
		data: { amount: 10_000 }
	});
	for (const itemId of [Item.VEGETOX_COSTUME, Item.GOBLIN_COSTUME, Item.DANGER_DETECTOR]) {
		json(await call(a, 'PUT', '/api/shop/buyitem/11', { itemId, quantity: 1 }));
	}
	expect((await wallet(a)).amount).toBe(4_000);
	expect((await open(a, camp)).statusCode).toBe(200);
	json(await equip(a, Item.GOBLIN_COSTUME));
	expect((await open(a, camp)).statusCode).toBe(409);
	json(await move(a, vegetoxPalace));
	expect((await first(a, vegetox)).links.map(option => option.id)).toEqual(['flee', 'come']);
	const guards = await select(a, await first(a, vegetox), 'come');
	const assets = { dinoz: await dinoz(a), wallet: await wallet(a), story: await snapshot(a) };
	const impossible = json<FightResult>(await fight(a, guards));
	expect(impossible).toMatchObject({ result: false, xpEarned: 0, goldEarned: 0, totalHpLost: 0, itemsUsed: [] });
	// Initial combatants are in the prepare step. Reinforcements are separate arrivals.
	const preparation = impossible.history.find(step => step.action === 'prepare');
	expect(
		preparation?.action === 'prepare' &&
			preparation.monsterList.map(({ fid }) => impossible.fighters.find(fighter => fighter.id === fid)?.name)
	).toEqual(Array(5).fill('veginf'));
	expect(await dinoz(a)).toEqual(assets.dinoz);
	expect(await wallet(a)).toEqual(assets.wallet);
	expect(await snapshot(a)).toEqual(assets.story);

	json(await equip(a, Item.GOBLIN_COSTUME, false));
	json(await equip(a, Item.VEGETOX_COSTUME));
	p = await select(a, await first(a, vegetox), 'come2');
	await select(a, p, 'wait');
	const at11 = await snapshot(a);
	expect(at11).toMatchObject({
		progression: 11,
		state: {
			timers: {
				frutoxStartedAt: new Date(clockStart).toISOString(),
				vegetoxStartedAt: new Date(clockStart + 20 * hour + 1).toISOString()
			}
		}
	});
	vi.setSystemTime(clockStart + 27 * hour + 1);
	expect((await select(a, await first(a, vegetox), 'come2')).links[0]?.id).toBe('wait');
	expect(await snapshot(a)).toEqual(at11);
	vi.setSystemTime(clockStart + 27 * hour + 2);
	p = await select(a, await first(a, vegetox), 'come2');
	json(await equip(a, Item.VEGETOX_COSTUME, false));
	expect((await link(a, p, 'go')).statusCode).toBe(409);
	const replacement = await actor(a.user, vegetoxPalace, [DinozStatusId.MONISL]);
	json(await equip(replacement, Item.VEGETOX_COSTUME));
	await select(replacement, await select(replacement, await first(replacement, vegetox), 'come2'), 'go');
	expect((await snapshot(a)).progression).toBe(12);
	expect((await dinoz(replacement)).items).toContainEqual(expect.objectContaining({ itemId: Item.VEGETOX_COSTUME }));
	expect((await dinoz(a)).status).toContainEqual(expect.objectContaining({ statusId: curse }));
	expect(await prisma.userRewards.count({ where: { userId: a.user.id } })).toBe(0);
});

it('requires completion and ownership, refuses fabricated choices, and suspends dialogue and combat', async () => {
	const lacking = await story(5, frutoxPalace, false);
	const a = await story(7);
	const b = await story(7);
	const inaccessible = await actor(a.user, frutoxPalace, [curse]);
	expect((await open(lacking, frutox)).statusCode).toBe(409);
	expect((await open(a, frutox)).statusCode).toBe(409);
	expect((await open(inaccessible, grotox)).statusCode).toBe(409);
	expect((await open({ user: b.user, id: a.id }, grotox)).statusCode).toBeGreaterThanOrEqual(400);
	const opening = await first(a, grotox);
	expect(
		(await fight(a, { ...opening, phaseId: 'fight' }, opening.links[0]?.sequenceProof)).statusCode
	).toBeGreaterThanOrEqual(400);
	const ready = await grotoxFight(a);
	expect((await fight(b, ready)).statusCode).toBeGreaterThanOrEqual(400);
	features.monisl = false;
	expect((await open(a, grotox)).statusCode).toBe(409);
	expect((await fight(a, ready)).statusCode).toBe(409);
	expect((await snapshot(a)).progression).toBe(7);
	expect((await snapshot(b)).progression).toBe(7);
	expect(await prisma.directFightReceipt.count()).toBe(0);
});

it('settles a defeat once, then rolls back a failed victory settlement and allows a safe retry', async () => {
	const a = await story(7);
	await prisma.dinoz.update({ where: { id: a.id }, data: { level: 1, life: 1, maxLife: 40, nbrUpFire: 0 } });
	let p = await grotoxFight(a);
	const lost = json<FightResult>(await fight(a, p));
	expect(lost).toMatchObject({ result: false, xpEarned: 0, goldEarned: 0 });
	expect(json(await fight(a, p))).toEqual(lost);
	expect((await snapshot(a)).progression).toBe(7);
	// Prepare the next legitimate attempt without waiting for healing and levelling.
	await prisma.dinoz.update({ where: { id: a.id }, data: strong });
	vi.setSystemTime(clockStart + 10);
	p = await grotoxFight(a);
	const before = { story: await snapshot(a), dinoz: await dinoz(a), wallet: await wallet(a) };
	const reward = fights.rewardFightVsMonstersTx;
	const failure = vi.spyOn(fights, 'rewardFightVsMonstersTx').mockImplementationOnce(async (...args) => {
		await reward(...args);
		throw Error('Injected J11 rollback after rewards');
	});
	try {
		expect((await fight(a, p)).statusCode).toBe(500);
	} finally {
		failure.mockRestore();
	}
	expect(await snapshot(a)).toEqual(before.story);
	expect(await dinoz(a)).toEqual(before.dinoz);
	expect(await wallet(a)).toEqual(before.wallet);
	expect(await prisma.directFightReceipt.count({ where: { userId: a.user.id } })).toBe(1);
	expect(json(await fight(a, p))).toMatchObject({ result: true });
	expect((await snapshot(a)).progression).toBe(8);
	expect(await prisma.directFightReceipt.count({ where: { userId: a.user.id } })).toBe(2);
});
