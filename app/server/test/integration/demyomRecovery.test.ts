import { randomUUID } from 'node:crypto';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { Ingredient } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { addAdminDinozStatus } from '../../src/Admin/Controller/adminDinoz.controller.js';
import { addStatusToDinoz } from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import * as gameLogs from '../../src/Gamelog/Controller/gamelog.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import { initialMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const feature = vi.hoisted(() => ({ enabled: true }));
vi.mock(import('../../src/config/game.config.js'), async original => {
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

const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const endpoint = '/api/admin/monisl/demyom/';
type User = Awaited<ReturnType<typeof createTestUser>>;
let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	feature.enabled = true;
	await cleanDatabase();
});
afterAll(async () => server.close());

function api(user: User, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, payload, headers: { cookie: createAuthCookie(server, user) } });
}

async function recoveryFixture(progression = 5) {
	const user = await createTestUser();
	const operator = await createTestUser({ role: 'ADMIN' });
	const dinoz = await createTestDinoz({ userId: user.id, canRename: false, placeId: PlaceEnum.PALAIS_DU_GROTOX });
	await addStatusToDinoz(dinoz.id, DinozStatusId.MONISL);
	await prisma.userScenario.create({
		data: { userId: user.id, scenarioKey: 'monisl', progression, state: initialMonislScenarioState }
	});
	const attemptId = randomUUID();
	await prisma.mtDungeonFightReceipt.create({
		data: {
			attemptId,
			token: randomUUID(),
			runId: randomUUID(),
			userId: user.id,
			leaderDinozId: dinoz.id,
			scenarioIndex: 0,
			result: {
				result: true,
				dungeonReturn: { mapId: 'mcuzco_2', leaderDinozId: dinoz.id },
				fighters: [{ id: -1, name: 'cuzbos', type: FighterType.BOSS, attacker: false }],
				history: [{ action: 'death', fighter: { id: -1 } }]
			}
		}
	});
	return {
		user,
		operator,
		dinoz,
		body: { userId: user.id, dinozId: dinoz.id, victoryAttemptId: attemptId, reason: 'Legacy Cuzcus review' }
	};
}

const countCurse = (dinozId: number) => prisma.dinozStatus.count({ where: { dinozId, statusId: curse } });

it('restores one owned Dinoz after a verified victory and mandatory gate, once under concurrency', async () => {
	const f = await recoveryFixture();
	const before = await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } });
	const story = await prisma.userScenario.findFirst();
	expect((await api(f.user, 'POST', endpoint + 'restore-curse', f.body)).statusCode).toBe(403);
	const send = () => api(f.operator, 'POST', endpoint + 'restore-curse', f.body);
	const results = await Promise.all([send(), send()]);
	for (const response of results) expect(response.statusCode, response.body).toBe(200);
	expect(results.map(response => response.json().outcome).sort()).toEqual(['already-applied', 'applied']);
	expect(await countCurse(f.dinoz.id)).toBe(1);
	expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } })).toEqual(before);
	expect(await prisma.userScenario.findFirst()).toEqual(story);
	expect(await prisma.gameLog.findMany({ where: { type: 'AdminAddStatus' } })).toEqual([
		expect.objectContaining({
			actorUserId: f.operator.id,
			dinozId: f.dinoz.id,
			retention: 'AUDIT',
			metadata: expect.objectContaining({ victoryAttemptId: f.body.victoryAttemptId, reason: f.body.reason })
		})
	]);
});

it('rejects ordinary status grants, unauthenticated evidence, unrelated Dinoz and existing recoverable casualties', async () => {
	const f = await recoveryFixture();
	await expect(addAdminDinozStatus(f.user.id, f.dinoz.id, curse)).rejects.toThrow('demyomRecoveryRequired');
	const other = await createTestUser();
	const unrelated = await createTestDinoz({ userId: other.id, canRename: false });
	const send = (changes: Partial<typeof f.body>) =>
		api(f.operator, 'POST', endpoint + 'restore-curse', { ...f.body, ...changes });
	expect((await send({ victoryAttemptId: randomUUID() })).statusCode).toBe(409);
	expect((await send({ dinozId: unrelated.id })).statusCode).toBe(409);
	await prisma.userScenario.updateMany({ where: { userId: f.user.id }, data: { progression: 7 } });
	expect((await send({})).statusCode).toBe(409);
	await prisma.userScenario.updateMany({ where: { userId: f.user.id }, data: { progression: 6 } });
	feature.enabled = false;
	expect((await send({})).statusCode).toBe(409);
	feature.enabled = true;
	const casualty = await createTestDinoz({ userId: f.user.id, life: 0 });
	await addStatusToDinoz(casualty.id, curse);
	expect((await send({})).statusCode).toBe(409);
	expect(await countCurse(f.dinoz.id)).toBe(0);
	expect(await countCurse(unrelated.id)).toBe(0);
	expect(await prisma.gameLog.count({ where: { type: 'AdminAddStatus' } })).toBe(0);
});

it('rolls back a restitution when its permanent audit record cannot be written', async () => {
	const f = await recoveryFixture();
	const audit = vi
		.spyOn(gameLogs, 'createGameLog')
		.mockRejectedValueOnce(new Error('Injected restitution audit failure'));
	try {
		const response = await api(f.operator, 'POST', endpoint + 'restore-curse', f.body);
		expect(response.statusCode, response.body).toBe(500);
		expect(await countCurse(f.dinoz.id)).toBe(0);
		expect(await prisma.gameLog.count({ where: { type: 'AdminAddStatus' } })).toBe(0);
	} finally {
		audit.mockRestore();
	}
	const retry = await api(f.operator, 'POST', endpoint + 'restore-curse', f.body);
	expect(retry.statusCode, retry.body).toBe(200);
	expect(await countCurse(f.dinoz.id)).toBe(1);
});

it.each(['missing', 'malformed'] as const)(
	'preserves a historical completion and rejects curse recovery with %s victory evidence',
	async evidence => {
		const f = await recoveryFixture();
		const key = { userId: f.user.id, dungeonId: 'mcuzco' };
		await prisma.monislDungeonCompletion.create({ data: { ...key, finalMapId: 'mcuzco_2' } });
		const receipt = { attemptId: f.body.victoryAttemptId };
		if (evidence === 'missing') {
			await prisma.mtDungeonFightReceipt.delete({ where: receipt });
		} else {
			await prisma.mtDungeonFightReceipt.update({
				where: receipt,
				data: { result: { result: true, history: [], dungeonReturn: { mapId: 'mcuzco_2' } } }
			});
		}
		const snapshot = () =>
			Promise.all([
				prisma.monislDungeonCompletion.findUniqueOrThrow({ where: { userId_dungeonId: key } }),
				prisma.userScenario.findFirstOrThrow({ where: { userId: f.user.id, scenarioKey: 'monisl' } }),
				prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } }),
				prisma.userWallet.findMany({ where: { userId: f.user.id }, orderBy: { id: 'asc' } }),
				prisma.mtDungeonFightReceipt.findMany({ where: { userId: f.user.id }, orderBy: { attemptId: 'asc' } }),
				prisma.mtDungeonFightAttempt.count({ where: { run: { userId: f.user.id } } })
			]);
		const before = await snapshot();
		const response = await api(f.operator, 'POST', endpoint + 'restore-curse', f.body);
		expect(response.statusCode, response.body).toBe(409);
		expect(response.json().code).toBe('demyomRecoveryReviewRequired');
		expect(await snapshot()).toEqual(before);
		expect(await countCurse(f.dinoz.id)).toBe(0);
		expect(await prisma.gameLog.count({ where: { type: 'AdminAddStatus' } })).toBe(0);
	}
);

async function marketFixture() {
	const seller = await createTestUser();
	const buyer = await createTestUser();
	const operator = await createTestUser({ role: 'ADMIN' });
	const dinoz = await createTestDinoz({ userId: seller.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
	await createTestDinoz({ userId: buyer.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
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
	const ingredientId = Ingredient.SILEX_TAILLE;
	await prisma.userIngredients.create({ data: { userId: seller.id, ingredientId, quantity: 1 } });
	const market = await api(seller, 'PUT', '/api/market/', {
		dinozId: dinoz.id,
		total: MARKET_MIN_VALUE,
		items: [],
		ingredients: [{ ingredientId, quantity: 1 }]
	});
	expect(market.statusCode, market.body).toBe(200);
	const offerId = market.json().id as number;
	const value = Math.ceil(MARKET_MIN_VALUE / 1000);
	const wallet = () =>
		prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: buyer.id, type: 'TREASURE_TICKET' } } });
	const before = await wallet();
	const placed = await api(buyer, 'POST', '/api/market/' + offerId + '/bid', { value });
	expect(placed.statusCode, placed.body).toBe(200);
	expect((await wallet()).amount).toBe(before.amount - value);
	const bid = await prisma.offerBid.findFirstOrThrow({ where: { offerId } });
	await addStatusToDinoz(dinoz.id, curse);
	const body = { offerId, bidId: bid.id, reason: 'Legacy market custody' };
	return { seller, buyer, operator, dinoz, body, wallet, before, ingredientId };
}

it('cancels a funded cursed listing once, refunds the real bidder and returns custody with the curse', async () => {
	const f = await marketFixture();
	const send = () => api(f.operator, 'POST', endpoint + 'cancel-funded-offer', f.body);
	expect((await api(f.seller, 'POST', endpoint + 'cancel-funded-offer', f.body)).statusCode).toBe(403);
	const results = await Promise.all([send(), send()]);
	for (const response of results) expect(response.statusCode, response.body).toBe(200);
	expect(results.map(response => response.json().outcome).sort()).toEqual(['already-applied', 'applied']);
	expect(await f.wallet()).toMatchObject({ amount: f.before.amount });
	expect(await prisma.dinoz.findUnique({ where: { id: f.dinoz.id } })).toMatchObject({
		userId: f.seller.id,
		state: null
	});
	expect(await countCurse(f.dinoz.id)).toBe(1);
	expect(await prisma.offer.findUnique({ where: { id: f.body.offerId } })).toBeNull();
	expect(
		await prisma.userIngredients.findFirst({ where: { userId: f.seller.id, ingredientId: f.ingredientId } })
	).toMatchObject({ quantity: 1 });
	expect(await prisma.gameLog.findMany({ where: { type: 'OfferCancelled' } })).toEqual([
		expect.objectContaining({
			actorUserId: f.operator.id,
			retention: 'AUDIT',
			metadata: expect.objectContaining({ offerId: f.body.offerId, bidderId: f.buyer.id, bidId: f.body.bidId })
		})
	]);
});

it('leaves custody and balances intact when the debit is unproved or the exact refund would overflow', async () => {
	const f = await marketFixture();
	const send = () => api(f.operator, 'POST', endpoint + 'cancel-funded-offer', f.body);
	await prisma.userWallet.update({ where: { id: (await f.wallet()).id }, data: { amount: 2_147_483_647 } });
	expect((await send()).statusCode).toBe(409);
	expect(await f.wallet()).toMatchObject({ amount: 2_147_483_647 });
	await prisma.gameLog.deleteMany({ where: { type: 'OfferBid' } });
	await prisma.userWallet.update({ where: { id: (await f.wallet()).id }, data: { amount: 0 } });
	expect((await send()).statusCode).toBe(409);
	expect(await f.wallet()).toMatchObject({ amount: 0 });
	expect(await prisma.dinoz.findUnique({ where: { id: f.dinoz.id } })).toMatchObject({
		userId: f.seller.id,
		state: 'selling'
	});
	expect(await prisma.offer.count({ where: { id: f.body.offerId } })).toBe(1);
	expect(await countCurse(f.dinoz.id)).toBe(1);
	expect(await prisma.gameLog.count({ where: { type: 'OfferCancelled' } })).toBe(0);
});

it('rolls back the refund, custody and cancellation of an ended offer if audit fails', async () => {
	const f = await marketFixture();
	await prisma.offer.update({ where: { id: f.body.offerId }, data: { endDate: new Date(Date.now() - 1_000) } });
	expect(await expireMarketOffer(f.body.offerId)).toBe(true);
	const before = await f.wallet();
	const send = () => api(f.operator, 'POST', endpoint + 'cancel-funded-offer', f.body);
	const audit = vi
		.spyOn(gameLogs, 'createGameLog')
		.mockRejectedValueOnce(new Error('Injected cancellation audit failure'));
	try {
		const response = await send();
		expect(response.statusCode, response.body).toBe(500);
		expect(await f.wallet()).toEqual(before);
		expect(await prisma.offer.findUnique({ where: { id: f.body.offerId } })).toMatchObject({ status: 'ENDED' });
		expect(await prisma.dinoz.findUnique({ where: { id: f.dinoz.id } })).toMatchObject({ state: 'selling' });
		expect(await prisma.gameLog.count({ where: { type: 'OfferCancelled' } })).toBe(0);
	} finally {
		audit.mockRestore();
	}
	const retry = await send();
	expect(retry.statusCode, retry.body).toBe(200);
	expect((await f.wallet()).amount).toBe(f.before.amount);
	expect(await countCurse(f.dinoz.id)).toBe(1);
});
