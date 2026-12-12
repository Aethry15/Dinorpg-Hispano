/**
 * M1.B.2-Cierre — the 35 ratified market integration scenarios (decision 288B).
 *
 * PREPARED, NOT EXECUTED. These tests need the isolated PostgreSQL of M1.C (separate authorization).
 * Do not run them through `test:integration` (it resets the database and runs prisma generate).
 *
 * Concurrency scenarios use test/helpers/advisoryLockBarrier.ts: an independent connection holds the
 * same advisory lock the services take, every competing operation is observed waiting in pg_locks
 * before release, and PostgreSQL's FIFO lock queue fixes their order. Assertions check invariants
 * (economic conservation, ownership, capacity, atomicity, no duplication) for the forced order.
 *
 * Scenarios 29, 30 (boundary), 34a/34b and 35a live in market-external-concurrency.test.ts; this file
 * adds the deterministic or missing variants. Scenario 28 is BLOCKED by E5 and is never reported as passed.
 */
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { shopListV2 } from '@dinorpg/core/models/shop/shopListV2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DinozState, GameLogType, MoneyType, OfferStatus } from '../../../prisma/index.js';
import { getUserMaxDinoz } from '../../src/Dinoz/Controller/getActiveDinoz.js';
import * as gameLogController from '../../src/Gamelog/Controller/gamelog.controller.js';
import { purgeOldGameLogs } from '../../src/Gamelog/Controller/gamelogMaintenance.controller.js';
import * as marketInventory from '../../src/Market/Helpers/marketInventory.helper.js';
import * as marketRanking from '../../src/Market/Helpers/marketRanking.helper.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { purchaseItemWithGold } from '../../src/Shop/Controller/purchaseItemWithGold.controller.js';
import { type AdvisoryKey, startQueued, withAdvisoryBarrier } from '../helpers/advisoryLockBarrier.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';
import { startPlayerSession } from '../helpers/player-session.js';

// Failure injection for rollback scenarios (7, 27, 322B-c): the real implementations run unless a test
// explicitly makes one call fail after earlier writes of the same transaction.
vi.mock('../../src/Market/Helpers/marketRanking.helper.js', async importOriginal => {
	const original = await importOriginal<typeof import('../../src/Market/Helpers/marketRanking.helper.js')>();
	return { ...original, transferDinozRankingTx: vi.fn(original.transferDinozRankingTx) };
});
vi.mock('../../src/Gamelog/Controller/gamelog.controller.js', async importOriginal => {
	const original = await importOriginal<typeof import('../../src/Gamelog/Controller/gamelog.controller.js')>();
	return { ...original, createGameLog: vi.fn(original.createGameLog) };
});
vi.mock('../../src/Market/Helpers/marketInventory.helper.js', async importOriginal => {
	const original = await importOriginal<typeof import('../../src/Market/Helpers/marketInventory.helper.js')>();
	return { ...original, addOfferContentToInventoryTx: vi.fn(original.addOfferContentToInventoryTx) };
});

type TestUser = Awaited<ReturnType<typeof createTestUser>>;

let server: FastifyInstance;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});

beforeEach(async () => {
	await cleanDatabase();
});

afterAll(async () => {
	await server.close();
});

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const minimumMarketBid = Math.ceil(MARKET_MIN_VALUE / 1_000);
const custodyItemId = itemList[Item.PAMPLEBOUM].itemId;

function expectMarketSuccess(response: Awaited<ReturnType<typeof call>>, step: string) {
	expectMarketStatus(response, 200, step);
}

type MarketResponse = Awaited<ReturnType<typeof call>>;

function describeMarketResponse(response: Pick<MarketResponse, 'statusCode' | 'json'>): string {
	let code = 'unavailable';
	try {
		const value = response.json<{ code?: unknown }>().code;
		if (typeof value === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(value)) code = value;
	} catch {
		// Keep the HTTP status when no JSON error code is available.
	}
	return `HTTP ${response.statusCode}, API code: ${code}`;
}

function expectMarketStatus(response: MarketResponse, expectedStatus: number, step: string) {
	if (response.statusCode !== expectedStatus) {
		expect(response.statusCode, `${step}: ${describeMarketResponse(response)}`).toBe(expectedStatus);
	}
}

function isMarketResponse(value: unknown): value is MarketResponse {
	return (
		typeof value === 'object' &&
		value !== null &&
		'statusCode' in value &&
		typeof value.statusCode === 'number' &&
		'json' in value &&
		typeof value.json === 'function'
	);
}

async function startQueuedWithResponseEvidence<T>(
	holder: Parameters<typeof startQueued>[0],
	key: AdvisoryKey,
	expectedWaiters: number,
	operation: () => Promise<T>
): Promise<{ result: Promise<T> }> {
	let outcome = 'operation still pending while the expected wait was not observed';
	try {
		return await startQueued(holder, key, expectedWaiters, async () => {
			try {
				const result = await operation();
				outcome = isMarketResponse(result)
					? `response received before the expected wait was observed: ${describeMarketResponse(result)}`
					: 'operation resolved before the expected wait was observed (no HTTP response)';
				return result;
			} catch (error) {
				outcome = 'operation rejected before the expected wait was observed (no HTTP response)';
				throw error;
			}
		});
	} catch (error) {
		throw new Error(`${error instanceof Error ? error.message : 'could not observe the advisory wait'}; ${outcome}`, {
			cause: error
		});
	}
}

const gameplay = (user: { id: string }): AdvisoryKey => ({ kind: 'gameplay', userId: user.id });
const offerKey = (offerId: number): AdvisoryKey => ({ kind: 'offer', offerId });

function call(user: TestUser, method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'PATCH', url: string, payload?: object) {
	return server.inject({
		method,
		url,
		headers: { cookie: createAuthCookie(server, user) },
		...(payload ? { payload } : {})
	});
}

/** A player with a named Dinoz standing at the market (required by every market action). */
async function marketPlayer(name: string) {
	const user = await createTestUser({ name });
	const presence = await createTestDinoz({ userId: user.id, placeId: PlaceEnum.PLACE_DU_MARCHE, canRename: false });
	return { user, presence };
}

async function marketDinoz(user: TestUser, overrides: Partial<Parameters<typeof createTestDinoz>[0]> = {}) {
	return createTestDinoz({ userId: user.id, placeId: PlaceEnum.PLACE_DU_MARCHE, canRename: false, ...overrides });
}

async function wallet(userId: string, type: MoneyType) {
	return (await prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId, type } } })).amount;
}

const publish = (
	seller: TestUser,
	body: { dinozId?: number | null; total?: number; items?: object[]; ingredients?: object[] }
) => call(seller, 'PUT', '/api/market/', { total: 1_000, items: [], ingredients: [], ...body });
const bid = (user: TestUser, offerId: number, value: number) =>
	call(user, 'POST', `/api/market/${offerId}/bid`, { value });
const cancel = (user: TestUser, offerId: number) => call(user, 'DELETE', `/api/market/${offerId}`);
const claim = (user: TestUser, offerId: number) => call(user, 'POST', `/api/market/${offerId}/claim`);
const follow = (user: TestUser, followerId: number, leaderId: number) =>
	call(user, 'POST', `/api/dinoz/${followerId}/follow/${leaderId}`);
const freeze = (user: TestUser, dinozId: number) => call(user, 'POST', `/api/dinoz/${dinozId}/freeze`);
const unfreeze = (user: TestUser, dinozId: number) => call(user, 'POST', `/api/dinoz/${dinozId}/unfreeze`);
const resetAccount = (user: TestUser) => call(user, 'POST', '/api/users/me/reset', { password: TEST_USER_PASSWORD });
const deleteAccount = (user: TestUser) =>
	call(user, 'DELETE', '/api/users/me/delete', { password: TEST_USER_PASSWORD });

async function suspend(user: TestUser, until: Date | null = new Date(Date.now() + 86_400_000)) {
	await prisma.user.update({ where: { id: user.id }, data: { bannedUntil: until } });
}

async function latestOfferOf(sellerId: string) {
	return prisma.offer.findFirstOrThrow({ where: { sellerId }, orderBy: { id: 'desc' } });
}

/** Publishes through the API (real escrow and CAS) and returns the stored offer. */
async function listDinoz(seller: TestUser, dinozId: number, total = 1_000) {
	const response = await publish(seller, { dinozId, total });
	if (total === MARKET_MIN_VALUE) expectMarketSuccess(response, 'publication');
	else expect(response.statusCode).toBe(200);
	return latestOfferOf(seller.id);
}

/** Moves the offer past its end date and runs the real expiration transaction. */
async function endOffer(offerId: number) {
	await prisma.offer.update({ where: { id: offerId }, data: { endDate: new Date(Date.now() - 1_000) } });
	expect(await expireMarketOffer(offerId)).toBe(true);
}

/** Seller lists a Dinoz, buyer wins it with a real funded bid, offer ends. */
async function endedDinozSale(sellerName: string, buyerName: string, bidValue = 2, total = 1_000) {
	const seller = await marketPlayer(sellerName);
	const buyer = await marketPlayer(buyerName);
	const dinoz = await marketDinoz(seller.user);
	const offer = await listDinoz(seller.user, dinoz.id, total);
	const response = await bid(buyer.user, offer.id, bidValue);
	if (total === MARKET_MIN_VALUE) expectMarketSuccess(response, 'bid');
	else expect(response.statusCode).toBe(200);
	await endOffer(offer.id);
	return { seller, buyer, dinoz, offer };
}

function endedDinozSaleAtMarketMinimum(sellerName: string, buyerName: string) {
	return endedDinozSale(sellerName, buyerName, minimumMarketBid, MARKET_MIN_VALUE);
}

/**
 * Ticket ledger: wallet tickets plus tickets escrowed in the top bid of every open offer.
 * Every market operation conserves it, except an ordinary claim, which converts the winning bid
 * into seller gold (value * 1000). Gold is reported separately.
 */
async function ledger() {
	const wallets = await prisma.userWallet.groupBy({ by: ['type'], _sum: { amount: true } });
	const openOffers = await prisma.offer.findMany({
		where: { status: { in: [OfferStatus.ONGOING, OfferStatus.ENDED] } },
		select: { bids: { orderBy: { value: 'desc' }, take: 1, select: { value: true, userId: true } } }
	});
	const escrow = openOffers.reduce((sum, offer) => sum + (offer.bids[0]?.userId ? offer.bids[0].value : 0), 0);
	const sum = (type: MoneyType) => wallets.find(w => w.type === type)?._sum.amount ?? 0;
	return { tickets: sum(MoneyType.TREASURE_TICKET) + escrow, gold: sum(MoneyType.GOLD) };
}

async function statusCodes(...responses: Promise<{ statusCode: number }>[]) {
	return (await Promise.all(responses)).map(response => response.statusCode);
}

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

describe('M1.B.2-Cierre — 35 market integration scenarios (prepared for M1.C, not executed)', () => {
	it('01: two concurrent publications of the same Dinoz by the same seller produce one offer', async () => {
		const { user: seller } = await marketPlayer('S01Seller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const first = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			const second = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			await holder.release();
			expect(await statusCodes(first.result, second.result)).toEqual([200, 400]);
		});
		expect(await prisma.offer.count({ where: { sellerId: seller.id } })).toBe(1);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.selling
		});
	});

	it('02: publication queued before a follow wins; the follow is refused and no group forms', async () => {
		const { user: seller } = await marketPlayer('S02Seller');
		const leader = await marketDinoz(seller);
		const follower = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: leader.id })
			);
			const followed = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				follow(seller, follower.id, leader.id)
			);
			await holder.release();
			expect(await statusCodes(published.result, followed.result)).toEqual([200, 400]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: follower.id } })).toMatchObject({ leaderId: null });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: leader.id } })).toMatchObject({
			state: DinozState.selling
		});
	});

	it('03: a follow queued before publication wins; publishing a group member is refused', async () => {
		const { user: seller } = await marketPlayer('S03Seller');
		const leader = await marketDinoz(seller);
		const follower = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const followed = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				follow(seller, follower.id, leader.id)
			);
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: leader.id })
			);
			await holder.release();
			expect(await statusCodes(followed.result, published.result)).toEqual([200, 400]);
		});
		expect(await prisma.offer.count()).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: leader.id } })).toMatchObject({ state: null });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: follower.id } })).toMatchObject({ leaderId: leader.id });
	});

	it('04: a transfer queued before the former owner follows with the sold Dinoz leaves no cross-account group', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S04Seller', 'S04Buyer');
		const sellerLeader = await marketDinoz(seller.user);
		await withAdvisoryBarrier([gameplay(seller.user)], async holder => {
			const claimed = await startQueuedWithResponseEvidence(holder, gameplay(seller.user), 1, () =>
				claim(buyer.user, offer.id)
			);
			const followed = await startQueuedWithResponseEvidence(holder, gameplay(seller.user), 2, () =>
				follow(seller.user, dinoz.id, sellerLeader.id)
			);
			await holder.release();
			expect(await statusCodes(claimed.result, followed.result)).toEqual([200, 400]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: buyer.user.id,
			leaderId: null,
			state: null
		});
	});

	it('05: a follow attempted on the sold Dinoz before the transfer is refused (selling state), then the claim succeeds', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S05Seller', 'S05Buyer');
		const sellerMember = await marketDinoz(seller.user);
		await withAdvisoryBarrier([gameplay(seller.user)], async holder => {
			const followed = await startQueuedWithResponseEvidence(holder, gameplay(seller.user), 1, () =>
				follow(seller.user, sellerMember.id, dinoz.id)
			);
			const claimed = await startQueuedWithResponseEvidence(holder, gameplay(seller.user), 2, () =>
				claim(buyer.user, offer.id)
			);
			await holder.release();
			expect(await statusCodes(followed.result, claimed.result)).toEqual([400, 200]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: sellerMember.id } })).toMatchObject({ leaderId: null });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ userId: buyer.user.id });
	});

	it('06: residual same-account followers of a listed Dinoz are detached, never transferred', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S06Seller', 'S06Buyer');
		const residual = await marketDinoz(seller.user);
		await prisma.dinoz.update({ where: { id: residual.id }, data: { leaderId: dinoz.id } }); // legacy data

		expectMarketSuccess(await claim(buyer.user, offer.id), 'claim');

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: residual.id } })).toMatchObject({
			userId: seller.user.id,
			leaderId: null
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ userId: buyer.user.id });
	});

	it('07: a failure after detaching followers rolls the whole claim back', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S07Seller', 'S07Buyer');
		const residual = await marketDinoz(seller.user);
		await prisma.dinoz.update({ where: { id: residual.id }, data: { leaderId: dinoz.id } });
		const before = await ledger();
		const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);
		vi.mocked(marketRanking.transferDinozRankingTx).mockRejectedValueOnce(new Error('injected failure after detach'));

		expect((await claim(buyer.user, offer.id)).statusCode).toBeGreaterThanOrEqual(400);

		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: seller.user.id,
			state: DinozState.selling
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: residual.id } })).toMatchObject({ leaderId: dinoz.id });
		expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold);
		expect(await ledger()).toEqual(before);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.OfferWon } })).toBe(0);
	});

	it('08: account-scoped scenarios (RASCA, MONISL, JVBZ) stay with each account after a sale', async () => {
		const { seller, buyer, offer } = await endedDinozSaleAtMarketMinimum('S08Seller', 'S08Buyer');
		// Data rows only: MONISL remains disabled; nothing here activates it.
		for (const scenarioKey of ['rasca', 'monisl', 'jvbz']) {
			await prisma.userScenario.create({ data: { userId: seller.user.id, scenarioKey, progression: 4, tracking: 1 } });
		}
		const sellerScenarios = await prisma.userScenario.findMany({
			where: { userId: seller.user.id },
			orderBy: { id: 'asc' }
		});
		const buyerScenarios = await prisma.userScenario.findMany({
			where: { userId: buyer.user.id },
			orderBy: { id: 'asc' }
		});

		expect((await claim(buyer.user, offer.id)).statusCode).toBe(200);

		expect(await prisma.userScenario.findMany({ where: { userId: seller.user.id }, orderBy: { id: 'asc' } })).toEqual(
			sellerScenarios
		);
		expect(await prisma.userScenario.findMany({ where: { userId: buyer.user.id }, orderBy: { id: 'asc' } })).toEqual(
			buyerScenarios
		);
	});

	it('09: the sold Dinoz keeps its own missions and skills; the buyer only discovers the skills', async () => {
		const seller = await marketPlayer('S09Seller');
		const buyer = await marketPlayer('S09Buyer');
		const dinoz = await marketDinoz(seller.user);
		await prisma.dinozSkills.create({ data: { dinozId: dinoz.id, skillId: 1 } });
		await prisma.dinozMissions.create({ data: { dinozId: dinoz.id, missionKey: 'm1b2-closure', progression: 2 } });
		const offer = await listDinoz(seller.user, dinoz.id, MARKET_MIN_VALUE);
		expectMarketSuccess(await bid(buyer.user, offer.id, minimumMarketBid), 'bid');
		await endOffer(offer.id);

		expect((await claim(buyer.user, offer.id)).statusCode).toBe(200);

		expect(await prisma.dinozSkills.findMany({ where: { dinozId: dinoz.id }, select: { skillId: true } })).toEqual([
			{ skillId: 1 }
		]);
		expect(await prisma.dinozMissions.findFirstOrThrow({ where: { dinozId: dinoz.id } })).toMatchObject({
			missionKey: 'm1b2-closure',
			progression: 2
		});
		expect((await prisma.user.findUniqueOrThrow({ where: { id: buyer.user.id } })).discoveredSkills).toContain(1);
	});

	it('10: a frozen Dinoz cannot be published', async () => {
		const { user: seller } = await marketPlayer('S10Seller');
		const dinoz = await marketDinoz(seller);
		await prisma.dinoz.update({ where: { id: dinoz.id }, data: { state: DinozState.frozen } });

		expect((await publish(seller, { dinozId: dinoz.id })).statusCode).toBe(400);

		expect(await prisma.offer.count()).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.frozen
		});
	});

	it('11: a published Dinoz cannot be frozen, even if it reaches the freeze preconditions', async () => {
		// Publication requires the market and freezing requires Gorges Profondes with FSPELE, so both
		// cannot be eligible at once; the protection that matters is the state CAS, checked here by
		// giving the listed Dinoz the freeze preconditions directly (legacy or administrative data).
		const { user: seller } = await marketPlayer('S11Seller');
		const dinoz = await marketDinoz(seller);
		await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		await prisma.dinoz.update({ where: { id: dinoz.id }, data: { placeId: PlaceEnum.GORGES_PROFONDES } });
		await prisma.dinozStatus.create({ data: { dinozId: dinoz.id, statusId: DinozStatusId.FSPELE } });

		expect((await freeze(seller, dinoz.id)).statusCode).toBe(400);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.selling
		});
	});

	it('12: unfreezing and a claim compete for the last active slot; exactly one succeeds', async () => {
		const { buyer, offer } = await endedDinozSaleAtMarketMinimum('S12Seller', 'S12Buyer');
		const max = getUserMaxDinoz(await prisma.user.findUniqueOrThrow({ where: { id: buyer.user.id } }));
		while ((await prisma.dinoz.count({ where: { userId: buyer.user.id, state: null } })) < max - 1) {
			await marketDinoz(buyer.user);
		}
		const frozen = await marketDinoz(buyer.user);
		await prisma.dinoz.update({ where: { id: frozen.id }, data: { state: DinozState.frozen } });
		await withAdvisoryBarrier([gameplay(buyer.user)], async holder => {
			const unfrozen = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 1, () =>
				unfreeze(buyer.user, frozen.id)
			);
			const claimed = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 2, () =>
				claim(buyer.user, offer.id)
			);
			await holder.release();
			expect((await statusCodes(unfrozen.result, claimed.result)).filter(code => code === 200)).toHaveLength(1);
		});
		const active = await prisma.dinoz.count({
			where: {
				userId: buyer.user.id,
				OR: [{ state: null }, { state: { notIn: [DinozState.frozen, DinozState.sacrificed] } }]
			}
		});
		expect(active).toBeLessThanOrEqual(max);
	});

	it('13: two claims compete for the last active slot; exactly one transfers', async () => {
		const buyer = await marketPlayer('S13Buyer');
		const sellerA = await marketPlayer('S13SellerA');
		const sellerB = await marketPlayer('S13SellerB');
		const dinozA = await marketDinoz(sellerA.user);
		const dinozB = await marketDinoz(sellerB.user);
		const offerA = await listDinoz(sellerA.user, dinozA.id, MARKET_MIN_VALUE);
		const offerB = await listDinoz(sellerB.user, dinozB.id, MARKET_MIN_VALUE);
		expect((await bid(buyer.user, offerA.id, minimumMarketBid)).statusCode).toBe(200);
		expect((await bid(buyer.user, offerB.id, minimumMarketBid)).statusCode).toBe(200);
		await endOffer(offerA.id);
		await endOffer(offerB.id);
		const max = getUserMaxDinoz(await prisma.user.findUniqueOrThrow({ where: { id: buyer.user.id } }));
		while ((await prisma.dinoz.count({ where: { userId: buyer.user.id } })) < max - 1) await marketDinoz(buyer.user);
		const before = await ledger();

		await withAdvisoryBarrier([gameplay(buyer.user)], async holder => {
			const first = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 1, () =>
				claim(buyer.user, offerA.id)
			);
			const second = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 2, () =>
				claim(buyer.user, offerB.id)
			);
			await holder.release();
			expect(await statusCodes(first.result, second.result)).toEqual([200, 400]);
		});

		expect(await prisma.dinoz.count({ where: { userId: buyer.user.id } })).toBe(max);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offerB.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		const after = await ledger();
		expect(after.tickets).toBe(before.tickets - minimumMarketBid); // only the successful claim consumed its escrow
		expect(after.gold).toBe(before.gold + minimumMarketBid * 1_000);
	});

	it('14: cancellation queued before expiration wins on the offer lock; expiration becomes a no-op', async () => {
		const { user: seller } = await marketPlayer('S14Seller');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		await prisma.offer.update({ where: { id: offer.id }, data: { endDate: new Date(Date.now() - 1_000) } });
		await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const cancelled = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 1, () =>
				cancel(seller, offer.id)
			);
			const expired = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 2, () =>
				expireMarketOffer(offer.id)
			);
			await holder.release();
			expect((await cancelled.result).statusCode).toBe(200);
			expect(await expired.result).toBe(false);
		});
		expect(await prisma.offer.count({ where: { id: offer.id } })).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ state: null });
	});

	it('15: cancellation, expiration and claim queued on one offer produce a single coherent outcome', async () => {
		const { user: seller } = await marketPlayer('S15Seller');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		await prisma.offer.update({ where: { id: offer.id }, data: { endDate: new Date(Date.now() - 1_000) } });
		await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const expired = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 1, () =>
				expireMarketOffer(offer.id)
			);
			const cancelled = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 2, () =>
				cancel(seller, offer.id)
			);
			expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
				status: OfferStatus.ONGOING
			});
			const earlyClaim = await claim(seller, offer.id);
			expectMarketStatus(earlyClaim, 400, 'claim before expiration');
			expect(earlyClaim.json().code).toBe('invalidOffer');

			await holder.release();
			expect(await expired.result).toBe(true);
			expectMarketStatus(await cancelled.result, 400, 'cancellation after expiration');

			expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id }, include: { bids: true } })).toMatchObject({
				status: OfferStatus.ENDED,
				bids: []
			});
			expectMarketSuccess(await claim(seller, offer.id), 'claim after expiration');
		});
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.CLAIMED
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: seller.id,
			state: null
		});
	});

	it('16: a double cancellation restores the escrow exactly once', async () => {
		const { user: seller } = await marketPlayer('S16Seller');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const first = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 1, () =>
				cancel(seller, offer.id)
			);
			const second = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () => cancel(seller, offer.id));
			await holder.release();
			expect(await statusCodes(first.result, second.result)).toEqual([200, 400]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ state: null });
		expect(await prisma.gameLog.count({ where: { type: GameLogType.OfferCancelled } })).toBe(1);
	});

	it('17: seller and winner claiming together settle once (one payment, one transfer)', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S17Seller', 'S17Buyer');
		const before = await ledger();
		const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);
		await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const bySeller = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 1, () =>
				claim(seller.user, offer.id)
			);
			// Both claims lock the same accounts in code-unit order; the second queues on the first of them.
			const firstAccount = [seller.user, buyer.user].sort((x, y) => (x.id < y.id ? -1 : 1))[0];
			const byWinner = await startQueuedWithResponseEvidence(holder, gameplay(firstAccount), 1, () =>
				claim(buyer.user, offer.id)
			);
			await holder.release();
			expect(await statusCodes(bySeller.result, byWinner.result)).toEqual([200, 400]);
		});
		expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold + minimumMarketBid * 1_000);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ userId: buyer.user.id });
		const after = await ledger();
		expect(after.tickets).toBe(before.tickets - minimumMarketBid);
		expect(after.gold).toBe(before.gold + minimumMarketBid * 1_000);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.GoldWon } })).toBe(1);
	});

	it('18: a bid queued while the offer reaches its end is refused and moves no tickets', async () => {
		const { user: seller } = await marketPlayer('S18Seller');
		const bidder = await marketPlayer('S18Bidder');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		const before = await ledger();
		await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const placed = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 1, () =>
				bid(bidder.user, offer.id, minimumMarketBid)
			);
			// The holder plays the clock: the end date is reached and committed before the bid re-reads.
			await holder.client.query(`UPDATE "Offer" SET "endDate" = now() - interval '1 second' WHERE id = $1`, [offer.id]);
			await holder.release();
			expect((await placed.result).statusCode).toBe(400);
		});
		expect(await prisma.offerBid.count({ where: { offerId: offer.id } })).toBe(0);
		expect(await ledger()).toEqual(before);
		expect(await expireMarketOffer(offer.id)).toBe(true);
	});

	it.each(['cancellation', 'bid'] as const)('19: %s commits first; a valid bid prevents cancellation', async first => {
		const seller = await marketPlayer('S19Seller');
		const bidder = await marketPlayer('S19Bidder');
		const dinoz = await marketDinoz(seller.user);
		const offer = await listDinoz(seller.user, dinoz.id, MARKET_MIN_VALUE);
		const tickets = await wallet(bidder.user.id, MoneyType.TREASURE_TICKET);
		const before = await ledger();
		const cancelSale = () => cancel(seller.user, offer.id);
		const placeBid = () => bid(bidder.user, offer.id, minimumMarketBid);
		const cancelFirst = first === 'cancellation';
		const [winner, rejected] = await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const initial = await startQueuedWithResponseEvidence(
				holder,
				offerKey(offer.id),
				1,
				cancelFirst ? cancelSale : placeBid
			);
			// The first operation holds the seller's gameplay lock while waiting for the offer.
			const competing = await startQueuedWithResponseEvidence(
				holder,
				gameplay(seller.user),
				1,
				cancelFirst ? placeBid : cancelSale
			);
			await holder.release();
			return Promise.all([initial.result, competing.result]);
		});
		expectMarketSuccess(winner, first);
		expectMarketStatus(rejected, 400, 'second operation');
		expect(rejected.json().code).toBe(cancelFirst ? 'invalidOffer' : 'offerInProgress');
		expect(await wallet(bidder.user.id, MoneyType.TREASURE_TICKET)).toBe(
			tickets - (cancelFirst ? 0 : minimumMarketBid)
		);
		const stored = await prisma.offer.findUnique({ where: { id: offer.id }, include: { bids: true } });
		if (cancelFirst) {
			expect(stored).toBeNull();
		} else {
			expect(stored).toMatchObject({
				status: OfferStatus.ONGOING,
				bids: [{ userId: bidder.user.id, value: minimumMarketBid }]
			});
		}
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: seller.user.id,
			state: cancelFirst ? null : DinozState.selling
		});
		expect(await ledger()).toEqual(before);
	});

	it('20: participants changed between the provisional read and the locks abort the claim (207A)', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S20Seller', 'S20Buyer');
		const outsider = await marketPlayer('S20Outsider');
		const outsiderDinoz = await marketDinoz(outsider.user);
		const before = await ledger();
		await withAdvisoryBarrier([gameplay(buyer.user)], async holder => {
			const claimed = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 1, () =>
				claim(buyer.user, offer.id)
			);
			// Concurrent committed writer: a foreign Dinoz joins the listed Dinoz's group.
			await holder.client.query(`UPDATE "Dinoz" SET "following" = $1 WHERE id = $2`, [dinoz.id, outsiderDinoz.id]);
			await holder.release();
			expect((await claimed.result).statusCode).toBe(400);
		});
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ userId: seller.user.id });
		expect(await ledger()).toEqual(before);
	});

	it('21: crossed transfers between two accounts settle both without deadlock', async () => {
		const a = await marketPlayer('S21A');
		const b = await marketPlayer('S21B');
		const dinozA = await marketDinoz(a.user);
		const dinozB = await marketDinoz(b.user);
		const offerA = await listDinoz(a.user, dinozA.id, MARKET_MIN_VALUE);
		const offerB = await listDinoz(b.user, dinozB.id, MARKET_MIN_VALUE);
		expect((await bid(b.user, offerA.id, minimumMarketBid)).statusCode).toBe(200);
		expect((await bid(a.user, offerB.id, minimumMarketBid)).statusCode).toBe(200);
		await endOffer(offerA.id);
		await endOffer(offerB.id);
		const [first] = [a.user, b.user].sort((x, y) => (x.id < y.id ? -1 : 1));
		await withAdvisoryBarrier([gameplay(first)], async holder => {
			const claimA = await startQueuedWithResponseEvidence(holder, gameplay(first), 1, () => claim(b.user, offerA.id));
			const claimB = await startQueuedWithResponseEvidence(holder, gameplay(first), 2, () => claim(a.user, offerB.id));
			await holder.release();
			expect(await statusCodes(claimA.result, claimB.result)).toEqual([200, 200]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinozA.id } })).toMatchObject({ userId: b.user.id });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinozB.id } })).toMatchObject({ userId: a.user.id });
	});

	it('22: account deletion queued behind a publication aborts on the changed snapshot (207A) and keeps both consistent', async () => {
		const { user: seller } = await marketPlayer('S22Seller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			const deleted = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () => deleteAccount(seller));
			await holder.release();
			// The deletion read its market snapshot before the publication committed: it must abort.
			expect(await statusCodes(published.result, deleted.result)).toEqual([200, 400]);
		});
		expect(await prisma.user.count({ where: { id: seller.id } })).toBe(1);
		expect(await prisma.offer.findFirstOrThrow({ where: { sellerId: seller.id } })).toMatchObject({
			dinozId: dinoz.id
		});
		// A retried deletion sees the offer and removes it together with the account.
		expect((await deleteAccount(seller)).statusCode).toBe(200);
		expect(await prisma.offer.count()).toBe(0);
	});

	it('23: account deletion queued behind a bid aborts (207A); a retried deletion removes only that bid', async () => {
		const { user: seller } = await marketPlayer('S23Seller');
		const bidder = await marketPlayer('S23Bidder');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		await withAdvisoryBarrier([gameplay(bidder.user)], async holder => {
			const placed = await startQueuedWithResponseEvidence(holder, gameplay(bidder.user), 1, () =>
				bid(bidder.user, offer.id, minimumMarketBid)
			);
			const deleted = await startQueuedWithResponseEvidence(holder, gameplay(bidder.user), 2, () =>
				deleteAccount(bidder.user)
			);
			await holder.release();
			expect(await statusCodes(placed.result, deleted.result)).toEqual([200, 400]);
		});
		expect(await prisma.offerBid.count({ where: { offerId: offer.id } })).toBe(1);
		expect((await deleteAccount(bidder.user)).statusCode).toBe(200);
		expect(await prisma.offerBid.count({ where: { offerId: offer.id } })).toBe(0);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ONGOING
		});
	});

	it('24: when the best bidder disappears, the seller recovers the Dinoz without any payment', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S24Seller', 'S24Buyer');
		const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);
		expect((await deleteAccount(buyer.user)).statusCode).toBe(200);

		expect((await claim(seller.user, offer.id)).statusCode).toBe(200);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: seller.user.id,
			state: null
		});
		expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.GoldWon } })).toBe(0);
	});

	it('25: an ended offer whose recorded winner is the seller is refused and left untouched', async () => {
		const { user: seller } = await marketPlayer('S25Seller');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		await prisma.offerBid.create({ data: { offerId: offer.id, userId: seller.id, userName: seller.name, value: 2 } }); // legacy
		await endOffer(offer.id);
		const before = await ledger();

		expect((await claim(seller, offer.id)).statusCode).toBe(400);

		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		expect(await ledger()).toEqual(before);
	});

	it.each(['delete', 'reset'] as const)(
		'26: %s of a seller with an ENDED sale refunds the funded winner once and removes the offer',
		async mode => {
			const { seller, buyer, offer } = await endedDinozSaleAtMarketMinimum(`S26Seller-${mode}`, `S26Buyer-${mode}`);
			const tickets = await wallet(buyer.user.id, MoneyType.TREASURE_TICKET);

			const response = mode === 'delete' ? await deleteAccount(seller.user) : await resetAccount(seller.user);

			expect(response.statusCode).toBe(200);
			expect(await wallet(buyer.user.id, MoneyType.TREASURE_TICKET)).toBe(tickets + minimumMarketBid);
			expect(await prisma.offer.count({ where: { id: offer.id } })).toBe(0);
		}
	);

	it('27: a failure after the seller payment rolls back payment, transfer, status and logs', async () => {
		const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S27Seller', 'S27Buyer');
		const before = await ledger();
		const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);
		vi.mocked(marketInventory.addOfferContentToInventoryTx).mockRejectedValueOnce(
			new Error('injected failure after payment')
		);

		expect((await claim(buyer.user, offer.id)).statusCode).toBeGreaterThanOrEqual(400);

		expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: seller.user.id,
			state: DinozState.selling
		});
		expect(await ledger()).toEqual(before);
		expect(await prisma.gameLog.count({ where: { type: { in: [GameLogType.GoldWon, GameLogType.OfferWon] } } })).toBe(
			0
		);
	});

	it.skip('28: BLOCKED BY E5 — concentration versus market publication (not implemented; never counted as passed)', () => {
		// Depends on decision E5 (concentration). No code is prepared until E5 is authorized.
	});

	it('30b: reset and expiration queued on the same boundary offer keep the reset blocked', async () => {
		const seller = await marketPlayer('S30Seller');
		const winner = await marketPlayer('S30Winner');
		const dinoz = await marketDinoz(seller.user);
		const offer = await listDinoz(seller.user, dinoz.id, MARKET_MIN_VALUE);
		expect((await bid(winner.user, offer.id, minimumMarketBid)).statusCode).toBe(200);
		await prisma.offer.update({ where: { id: offer.id }, data: { endDate: new Date(Date.now() - 1) } });
		const scenarios = await prisma.userScenario.count({ where: { userId: winner.user.id } });
		await withAdvisoryBarrier([offerKey(offer.id)], async holder => {
			const expired = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 1, () =>
				expireMarketOffer(offer.id)
			);
			const reset = await startQueuedWithResponseEvidence(holder, offerKey(offer.id), 2, () =>
				resetAccount(winner.user)
			);
			await holder.release();
			expect(await expired.result).toBe(true);
			const response = await reset.result;
			expect(response.statusCode).toBe(400);
			// Either the pending-purchase guard or the 207A snapshot abort may refuse it; both keep data intact.
			expect(['pendingMarketPurchaseBeforeReset', 'invalidOffer']).toContain(response.json().code);
		});
		expect(await prisma.userScenario.count({ where: { userId: winner.user.id } })).toBe(scenarios);
		expect(await prisma.offerBid.count({ where: { offerId: offer.id, userId: winner.user.id } })).toBe(1);
	});

	describe('31-32: suspended accounts keep legitimately acquired economic rights (323B, reaffirming 225B)', () => {
		it('31a: a suspended winner keeps the purchase; the seller can settle it and is paid once', async () => {
			const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S31aSeller', 'S31aBuyer');
			await suspend(buyer.user);
			const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);

			expect((await claim(buyer.user, offer.id)).statusCode).toBe(401); // the suspended session is denied
			expect((await claim(seller.user, offer.id)).statusCode).toBe(200);

			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
				userId: buyer.user.id
			});
			expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold + minimumMarketBid * 1_000);
		});

		it('31b: a suspended seller is paid for a legitimate sale claimed by the buyer (third-party rights)', async () => {
			const { seller, buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S31bSeller', 'S31bBuyer');
			await suspend(seller.user);
			const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);

			expect((await claim(buyer.user, offer.id)).statusCode).toBe(200);

			expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold + minimumMarketBid * 1_000);
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
				userId: buyer.user.id
			});
		});

		it('31c: a pending purchase can be claimed by the winner once the suspension has ended', async () => {
			const { buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S31cSeller', 'S31cBuyer');
			await suspend(buyer.user);
			expect((await claim(buyer.user, offer.id)).statusCode).toBe(401);
			await suspend(buyer.user, null);
			expect((await claim(buyer.user, offer.id)).statusCode).toBe(401);

			const cookie = await startPlayerSession(server, buyer.user.name);
			const response = await server.inject({
				method: 'POST',
				url: `/api/market/${offer.id}/claim`,
				headers: { cookie }
			});
			expect(response.statusCode, 'claim after suspension: ' + describeMarketResponse(response)).toBe(200);

			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
				userId: buyer.user.id
			});
		});

		it('31d: a suspended account is not a deleted one: the Dinoz goes to the suspended winner, not back to the seller', async () => {
			const suspendedSale = await endedDinozSaleAtMarketMinimum('S31dSellerA', 'S31dSuspended');
			const deletedSale = await endedDinozSaleAtMarketMinimum('S31dSellerB', 'S31dDeleted');
			await suspend(suspendedSale.buyer.user);
			expect((await deleteAccount(deletedSale.buyer.user)).statusCode).toBe(200);

			expect((await claim(suspendedSale.seller.user, suspendedSale.offer.id)).statusCode).toBe(200);
			expect((await claim(deletedSale.seller.user, deletedSale.offer.id)).statusCode).toBe(200);

			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: suspendedSale.dinoz.id } })).toMatchObject({
				userId: suspendedSale.buyer.user.id
			});
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: deletedSale.dinoz.id } })).toMatchObject({
				userId: deletedSale.seller.user.id,
				state: null
			});
		});

		it('31e: suspension gives no bypass: no new offer, bid, cancellation or claim from the suspended account', async () => {
			const seller = await marketPlayer('S31eSeller');
			const suspended = await marketPlayer('S31eSuspended');
			const ownDinoz = await marketDinoz(suspended.user);
			const listed = await marketDinoz(seller.user);
			const offer = await listDinoz(seller.user, listed.id, MARKET_MIN_VALUE);
			await suspend(suspended.user);
			const before = await ledger();

			expectMarketStatus(
				await publish(suspended.user, { total: MARKET_MIN_VALUE, dinozId: ownDinoz.id }),
				401,
				'suspended publication'
			);
			expectMarketStatus(await bid(suspended.user, offer.id, minimumMarketBid), 401, 'bid');
			expectMarketStatus(await cancel(suspended.user, offer.id), 401, 'cancel');
			expectMarketStatus(await claim(suspended.user, offer.id), 401, 'claim');

			expect(await prisma.offer.count({ where: { sellerId: suspended.user.id } })).toBe(0);
			expect(await prisma.offerBid.count({ where: { offerId: offer.id } })).toBe(0);
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: ownDinoz.id } })).toMatchObject({ state: null });
			expect(await ledger()).toEqual(before);
		});

		it('31f: delivery to a suspended winner respects capacity atomically (no gold without delivery)', async () => {
			const { seller, buyer, offer } = await endedDinozSaleAtMarketMinimum('S31fSeller', 'S31fBuyer');
			const max = getUserMaxDinoz(await prisma.user.findUniqueOrThrow({ where: { id: buyer.user.id } }));
			while ((await prisma.dinoz.count({ where: { userId: buyer.user.id } })) < max) await marketDinoz(buyer.user);
			await suspend(buyer.user);
			const before = await ledger();
			const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);

			expect((await claim(seller.user, offer.id)).statusCode).toBe(400);

			expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
				status: OfferStatus.ENDED
			});
			expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold);
			expect(await ledger()).toEqual(before);
		});

		it('32: an outbid suspended participant is refunded exactly once', async () => {
			const { user: seller } = await marketPlayer('S32Seller');
			const suspended = await marketPlayer('S32Suspended');
			const other = await marketPlayer('S32Other');
			const dinoz = await marketDinoz(seller);
			const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
			expect((await bid(suspended.user, offer.id, minimumMarketBid)).statusCode).toBe(200);
			const afterBid = await wallet(suspended.user.id, MoneyType.TREASURE_TICKET);
			await suspend(suspended.user);

			expect((await bid(other.user, offer.id, minimumMarketBid + 1)).statusCode).toBe(200);

			expect(await wallet(suspended.user.id, MoneyType.TREASURE_TICKET)).toBe(afterBid + minimumMarketBid);
			expect(await prisma.gameLog.count({ where: { type: GameLogType.OfferBid, userId: other.user.id } })).toBe(1);
		});
	});

	it('33: a legacy cross-account follower is detached on transfer and keeps its owner', async () => {
		const { buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S33Seller', 'S33Buyer');
		const thirdParty = await marketPlayer('S33Third');
		const foreignFollower = await marketDinoz(thirdParty.user);
		await prisma.dinoz.update({ where: { id: foreignFollower.id }, data: { leaderId: dinoz.id } }); // historical data

		expect((await claim(buyer.user, offer.id)).statusCode).toBe(200);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: foreignFollower.id } })).toMatchObject({
			userId: thirdParty.user.id,
			leaderId: null
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ userId: buyer.user.id });
	});

	describe('34: legacy recoveries with combined funding evidence (316B)', () => {
		async function sellerlessOffer(winner: TestUser, withBid: 'api' | 'row') {
			const offer = await prisma.offer.create({
				data: {
					sellerId: null,
					sellerName: 'Deleted Seller',
					endDate: new Date(Date.now() + 60_000),
					total: 1_000,
					status: OfferStatus.ONGOING,
					items: { create: [{ itemId: 1, quantity: 1, isIngredient: false }] }
				}
			});
			if (withBid === 'api') {
				expect((await bid(winner, offer.id, 2)).statusCode).toBe(200); // real debit + OfferBid log
			} else {
				await prisma.offerBid.create({
					data: { offerId: offer.id, userId: winner.id, userName: winner.name, value: 2 }
				});
			}
			await endOffer(offer.id);
			return offer;
		}

		it('34c: delivers a sellerless offer once when the exact bid log exists, without seller gold', async () => {
			const winner = await marketPlayer('S34cWinner');
			const offer = await sellerlessOffer(winner.user, 'api');
			const before = await ledger();

			expect((await claim(winner.user, offer.id)).statusCode).toBe(200);
			expect((await claim(winner.user, offer.id)).statusCode).toBe(400);

			expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
				status: OfferStatus.CLAIMED
			});
			expect(
				await prisma.userItems.findUnique({ where: { itemId_userId: { itemId: 1, userId: winner.user.id } } })
			).toMatchObject({
				quantity: 1
			});
			const after = await ledger();
			expect(after.gold).toBe(before.gold);
			expect(after.tickets).toBe(before.tickets - 2); // escrow consumed by the delivery, no refund on top
		});

		it('34d: keeps a sellerless offer ENDED for review when no bid log proves funding', async () => {
			const winner = await marketPlayer('S34dWinner');
			const offer = await sellerlessOffer(winner.user, 'row');
			const before = await ledger();

			expect((await claim(winner.user, offer.id)).statusCode).toBe(400);

			expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
				status: OfferStatus.ENDED
			});
			expect(await prisma.offerItem.count({ where: { offerId: offer.id } })).toBe(1);
			expect(await ledger()).toEqual(before);
			// 283B: the pending purchase keeps the winner's reset blocked.
			expect((await resetAccount(winner.user)).json().code).toBe('pendingMarketPurchaseBeforeReset');
		});

		it('34e: refunds once and records the settlement when the advertised Dinoz vanished', async () => {
			const { buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S34eSeller', 'S34eBuyer');
			await prisma.dinoz.delete({ where: { id: dinoz.id } });
			const tickets = await wallet(buyer.user.id, MoneyType.TREASURE_TICKET);

			expectMarketStatus(await claim(buyer.user, offer.id), 200, 'claim');
			expectMarketStatus(await claim(buyer.user, offer.id), 400, 'claim');

			expect(await wallet(buyer.user.id, MoneyType.TREASURE_TICKET)).toBe(tickets + minimumMarketBid);
			const settlement = await prisma.gameLog.findFirstOrThrow({ where: { type: GameLogType.OfferWon } });
			expect(settlement.metadata).toMatchObject({
				offerId: offer.id,
				settlement: 'missingDinozRefund',
				refundedValue: minimumMarketBid
			});
		});

		it('34f: keeps a vanished-Dinoz offer for review when an administrator adjusted the winner tickets after the bid', async () => {
			const { buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S34fSeller', 'S34fBuyer');
			await prisma.dinoz.delete({ where: { id: dinoz.id } });
			await prisma.gameLog.create({
				data: {
					type: GameLogType.AdminAddMoney,
					retention: 'AUDIT',
					userId: buyer.user.id,
					values: [buyer.user.id, MoneyType.TREASURE_TICKET, String(minimumMarketBid)],
					metadata: { section: 'wallet', payload: { type: MoneyType.TREASURE_TICKET, amount: minimumMarketBid } }
				}
			});
			const tickets = await wallet(buyer.user.id, MoneyType.TREASURE_TICKET);

			expect((await claim(buyer.user, offer.id)).statusCode).toBe(400);

			expect(await wallet(buyer.user.id, MoneyType.TREASURE_TICKET)).toBe(tickets);
			expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
				status: OfferStatus.ENDED
			});
		});
	});

	it('35b: a Dinoz published first cannot be registered for the current tournament', async () => {
		// Precondition to confirm at first M1.C run: the tournament below must be in QUALIFICATION
		// for TournamentManager (same fixture shape as 35a). The invariant asserted holds either way.
		const { user: seller } = await marketPlayer('S35bSeller');
		const dinoz = await marketDinoz(seller);
		await prisma.dojo.create({ data: { userId: seller.id } });
		await prisma.tournament.create({
			data: {
				date: new Date(Date.now() - 60 * 60 * 1000),
				formatName: 'M1B2-closure',
				levelLimit: 50,
				raceMinimum: 1,
				teamRace: String(dinoz.raceId),
				teamSize: 1,
				cashPrice: 0,
				poison: false,
				itemsAllowed: true,
				nextRound: new Date(Date.now() + 24 * 60 * 60 * 1000)
			}
		});
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			const registered = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				call(seller, 'POST', '/api/dojo/tournament/team', { team: [dinoz.id] })
			);
			await holder.release();
			expect((await published.result).statusCode).toBe(200);
			expect((await registered.result).statusCode).toBeGreaterThanOrEqual(400);
		});
		expect(await prisma.tournamentTeam.count()).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.selling
		});
	});
});

describe('321B: gold purchases coordinated with market deliveries (prepared for M1.C, not executed)', () => {
	const goldItem = Object.values(itemList).find(item => item.itemId === 1);
	if (!goldItem) throw new Error('item 1 must exist in the core item list');

	async function itemQuantity(userId: string, itemId = 1) {
		return (await prisma.userItems.findUnique({ where: { itemId_userId: { itemId, userId } } }))?.quantity ?? 0;
	}

	/** Seller lists one unit of a sellable item; the buyer wins it with a funded bid; the offer ends. */
	async function endedItemSale(prefix: string) {
		const seller = await marketPlayer(`${prefix}Seller`);
		const buyer = await marketPlayer(`${prefix}Buyer`);
		await prisma.userItems.create({ data: { userId: seller.user.id, itemId: custodyItemId, quantity: 1 } });
		expectMarketSuccess(
			await publish(seller.user, { total: MARKET_MIN_VALUE, items: [{ itemId: custodyItemId, quantity: 1 }] }),
			'item publication'
		);
		const offer = await latestOfferOf(seller.user.id);
		expectMarketSuccess(await bid(buyer.user, offer.id, minimumMarketBid), 'item bid');
		await endOffer(offer.id);
		return { seller, buyer, offer };
	}

	it('321B-a: a market delivery holding the account lock first makes the queued purchase see the real capacity', async () => {
		const { user: buyer } = await marketPlayer('P321aBuyer');
		const max = goldItem.maxQuantity;
		await prisma.userItems.create({ data: { userId: buyer.id, itemId: 1, quantity: max - 1 } });
		const gold = await wallet(buyer.id, MoneyType.GOLD);
		await withAdvisoryBarrier([gameplay(buyer)], async holder => {
			// The holder plays an open claim: it owns the account lock and adds the last free unit.
			await holder.client.query(`UPDATE user_items SET quantity = quantity + 1 WHERE "userId" = $1 AND "itemId" = 1`, [
				buyer.id
			]);
			const purchase = await startQueued(holder, gameplay(buyer), 1, () =>
				purchaseItemWithGold({ userId: buyer.id, itemId: 1, quantity: 1, unitPrice: 1, maxQuantity: max })
			);
			await holder.release();
			await expect(purchase.result).rejects.toThrow('maxQuantityInventory');
		});
		expect(await itemQuantity(buyer.id)).toBe(max);
		expect(await wallet(buyer.id, MoneyType.GOLD)).toBe(gold); // no debit on rejection
	});

	it('321B-b: a purchase queued before a claim fills the slot; the claim is refused and settles nothing', async () => {
		const { seller, buyer, offer } = await endedItemSale('P321b');
		const max = itemList[Item.PAMPLEBOUM].maxQuantity;
		await prisma.userItems.upsert({
			where: { itemId_userId: { itemId: custodyItemId, userId: buyer.user.id } },
			create: { userId: buyer.user.id, itemId: custodyItemId, quantity: max - 1 },
			update: { quantity: max - 1 }
		});
		const buyerGold = await wallet(buyer.user.id, MoneyType.GOLD);
		const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);
		await withAdvisoryBarrier([gameplay(buyer.user)], async holder => {
			const purchase = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 1, () =>
				purchaseItemWithGold({
					userId: buyer.user.id,
					itemId: custodyItemId,
					quantity: 1,
					unitPrice: 1,
					maxQuantity: max
				})
			);
			const claimed = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 2, () =>
				claim(buyer.user, offer.id)
			);
			await holder.release();
			await expect(purchase.result).resolves.toMatchObject({ totalPrice: 1 });
			expect((await claimed.result).statusCode).toBe(400);
		});
		expect(await itemQuantity(buyer.user.id, custodyItemId)).toBe(max);
		expect(await wallet(buyer.user.id, MoneyType.GOLD)).toBe(buyerGold - 1);
		expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
	});

	it('321B-c: a claim queued before a purchase delivers first; the purchase is refused without debit', async () => {
		const { buyer, offer } = await endedItemSale('P321c');
		const max = itemList[Item.PAMPLEBOUM].maxQuantity;
		await prisma.userItems.upsert({
			where: { itemId_userId: { itemId: custodyItemId, userId: buyer.user.id } },
			create: { userId: buyer.user.id, itemId: custodyItemId, quantity: max - 1 },
			update: { quantity: max - 1 }
		});
		const buyerGold = await wallet(buyer.user.id, MoneyType.GOLD);
		await withAdvisoryBarrier([gameplay(buyer.user)], async holder => {
			const claimed = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 1, () =>
				claim(buyer.user, offer.id)
			);
			const purchase = await startQueuedWithResponseEvidence(holder, gameplay(buyer.user), 2, () =>
				purchaseItemWithGold({
					userId: buyer.user.id,
					itemId: custodyItemId,
					quantity: 1,
					unitPrice: 1,
					maxQuantity: max
				})
			);
			await holder.release();
			expect((await claimed.result).statusCode).toBe(200);
			await expect(purchase.result).rejects.toThrow('maxQuantityInventory');
		});
		expect(await itemQuantity(buyer.user.id, custodyItemId)).toBe(max);
		expect(await wallet(buyer.user.id, MoneyType.GOLD)).toBe(buyerGold);
	});
});

describe('322B / 317E: residual custody and its evidence (prepared for M1.C, not executed)', () => {
	/** A sale whose advertised Dinoz vanished, with one residual item escrowed in the offer. */
	async function vanishedDinozSaleWithResidue(prefix: string, total = 1_000, bidValue = 3, itemId = 1) {
		const seller = await marketPlayer(`${prefix}Seller`);
		const buyer = await marketPlayer(`${prefix}Buyer`);
		const dinoz = await marketDinoz(seller.user);
		await prisma.userItems.create({ data: { userId: seller.user.id, itemId, quantity: 1 } });
		expectMarketSuccess(
			await publish(seller.user, { total, dinozId: dinoz.id, items: [{ itemId, quantity: 1 }] }),
			'custody publication'
		);
		const offer = await latestOfferOf(seller.user.id);
		expect((await bid(buyer.user, offer.id, bidValue)).statusCode).toBe(200);
		await endOffer(offer.id);
		await prisma.dinoz.delete({ where: { id: dinoz.id } });
		return { seller, buyer, offer };
	}

	it('322B-a: the refund pays no seller, keeps the residue attached and cannot be repeated', async () => {
		const { seller, buyer, offer } = await vanishedDinozSaleWithResidue(
			'C322a',
			MARKET_MIN_VALUE,
			minimumMarketBid,
			custodyItemId
		);
		const sellerGold = await wallet(seller.user.id, MoneyType.GOLD);
		const tickets = await wallet(buyer.user.id, MoneyType.TREASURE_TICKET);

		expectMarketStatus(await claim(buyer.user, offer.id), 200, 'claim');
		expectMarketStatus(await claim(buyer.user, offer.id), 400, 'claim');
		expectMarketStatus(await claim(seller.user, offer.id), 400, 'claim');

		expect(await wallet(buyer.user.id, MoneyType.TREASURE_TICKET)).toBe(tickets + minimumMarketBid);
		expect(await wallet(seller.user.id, MoneyType.GOLD)).toBe(sellerGold);
		expect(
			await prisma.offerItem.findMany({ where: { offerId: offer.id }, select: { itemId: true, quantity: true } })
		).toEqual([{ itemId: custodyItemId, quantity: 1 }]);
		expect(
			await prisma.userItems.findUnique({ where: { itemId_userId: { itemId: custodyItemId, userId: buyer.user.id } } })
		).toBeNull();
		expect(
			await prisma.userItems.findUnique({ where: { itemId_userId: { itemId: custodyItemId, userId: seller.user.id } } })
		).toBeNull();
	});

	it('322B-b: deleting or resetting the related accounts keeps the residue identifiable and attached', async () => {
		const { seller, buyer, offer } = await vanishedDinozSaleWithResidue(
			'C322b',
			MARKET_MIN_VALUE,
			minimumMarketBid,
			custodyItemId
		);
		expectMarketStatus(await claim(buyer.user, offer.id), 200, 'claim');

		expectMarketStatus(await resetAccount(buyer.user), 200, 'resetAccount');
		expectMarketStatus(await deleteAccount(seller.user), 200, 'deleteAccount');

		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.CLAIMED,
			sellerId: null, // SetNull: the row survives, the snapshot name stays
			dinozId: null,
			dinozDetails: expect.any(String)
		});
		expect(await prisma.offerItem.count({ where: { offerId: offer.id } })).toBe(1);
	});

	it('322B-c: a failure after the refund rolls back the refund, the status and the settlement record', async () => {
		const { buyer, offer } = await vanishedDinozSaleWithResidue(
			'C322c',
			MARKET_MIN_VALUE,
			minimumMarketBid,
			custodyItemId
		);
		const tickets = await wallet(buyer.user.id, MoneyType.TREASURE_TICKET);
		vi.mocked(gameLogController.createGameLog).mockRejectedValueOnce(new Error('injected failure after refund'));

		expect((await claim(buyer.user, offer.id)).statusCode).toBeGreaterThanOrEqual(400);

		expect(await wallet(buyer.user.id, MoneyType.TREASURE_TICKET)).toBe(tickets);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		expect(await prisma.offerItem.count({ where: { offerId: offer.id } })).toBe(1);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.OfferWon } })).toBe(0);
	});

	it('317E-a: the real purge keeps aged evidence of pending and custody offers and purges resolved ones', async () => {
		const custody = await vanishedDinozSaleWithResidue(
			'R317Custody',
			MARKET_MIN_VALUE,
			minimumMarketBid,
			custodyItemId
		);
		expectMarketStatus(await claim(custody.buyer.user, custody.offer.id), 200, 'claim');
		const pending = await endedDinozSaleAtMarketMinimum('R317PendingSeller', 'R317PendingBuyer');
		const resolved = await endedDinozSaleAtMarketMinimum('R317DoneSeller', 'R317DoneBuyer');
		expectMarketStatus(await claim(resolved.buyer.user, resolved.offer.id), 200, 'claim');
		await prisma.gameLog.create({ data: { type: GameLogType.Move, userId: resolved.buyer.user.id } });
		// Age every TEMPORARY log beyond the 30-day policy (test data only).
		await prisma.gameLog.updateMany({
			where: { retention: 'TEMPORARY' },
			data: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) }
		});

		await purgeOldGameLogs();

		const remainingFor = async (offerId: number) =>
			prisma.gameLog.count({ where: { metadata: { path: ['offerId'], equals: offerId } } });
		expect(await remainingFor(custody.offer.id)).toBeGreaterThanOrEqual(2); // bid + refund settlement
		expect(await remainingFor(pending.offer.id)).toBeGreaterThanOrEqual(2); // OfferNew + OfferBid
		expect(await remainingFor(resolved.offer.id)).toBe(0);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.Move } })).toBe(0);
	});

	it('317E-b: after an aged pending offer is claimed, the next purge releases its evidence', async () => {
		const sale = await endedDinozSaleAtMarketMinimum('R317bSeller', 'R317bBuyer');
		await prisma.gameLog.updateMany({
			where: { retention: 'TEMPORARY' },
			data: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) }
		});
		await purgeOldGameLogs();
		expect(
			await prisma.gameLog.count({ where: { metadata: { path: ['offerId'], equals: sale.offer.id } } })
		).toBeGreaterThanOrEqual(2); // kept while the offer is ENDED
		expect((await claim(sale.buyer.user, sale.offer.id)).statusCode).toBe(200);
		await prisma.gameLog.updateMany({
			where: { retention: 'TEMPORARY' },
			data: { createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) }
		});

		await purgeOldGameLogs();

		expect(await prisma.gameLog.count({ where: { metadata: { path: ['offerId'], equals: sale.offer.id } } })).toBe(0);
	});
});

describe('325B: custody identification and retention (prepared for M1.C, not executed)', () => {
	const aged = () => new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
	const logsOf = (offerId: number) =>
		prisma.gameLog.count({ where: { metadata: { path: ['offerId'], equals: offerId } } });

	async function ageTemporaryLogs() {
		await prisma.gameLog.updateMany({ where: { retention: 'TEMPORARY' }, data: { createdAt: aged() } });
	}

	it('325B-a: a normally settled offer returns to the ordinary policy', async () => {
		const sale = await endedDinozSaleAtMarketMinimum('K325aSeller', 'K325aBuyer');
		expect((await claim(sale.buyer.user, sale.offer.id)).statusCode).toBe(200);
		await ageTemporaryLogs();

		await purgeOldGameLogs();

		expect(await logsOf(sale.offer.id)).toBe(0);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: sale.offer.id } })).toMatchObject({
			status: OfferStatus.CLAIMED
		});
	});

	it('325B-b: a settled offer whose Dinoz disappears later is a structural match only; nothing is paid or delivered again', async () => {
		const seller = await marketPlayer('K325bSeller');
		const buyer = await marketPlayer('K325bBuyer');
		const dinoz = await marketDinoz(seller.user);
		await prisma.userItems.create({ data: { userId: seller.user.id, itemId: custodyItemId, quantity: 1 } });
		expectMarketSuccess(
			await publish(seller.user, {
				total: MARKET_MIN_VALUE,
				dinozId: dinoz.id,
				items: [{ itemId: custodyItemId, quantity: 1 }]
			}),
			'custody publication'
		);
		const offer = await latestOfferOf(seller.user.id);
		expectMarketStatus(await bid(buyer.user, offer.id, minimumMarketBid), 200, 'bid');
		await endOffer(offer.id);
		expectMarketStatus(await claim(buyer.user, offer.id), 200, 'claim');
		const before = await ledger();
		await prisma.dinoz.delete({ where: { id: dinoz.id } }); // later, unrelated disappearance
		await ageTemporaryLogs();

		await purgeOldGameLogs();

		// Documented conservative behaviour: the remaining logs are kept (over-retention only).
		expect(await logsOf(offer.id)).toBeGreaterThan(0);
		expectMarketStatus(await claim(buyer.user, offer.id), 400, 'claim');
		expectMarketStatus(await claim(seller.user, offer.id), 400, 'claim');
		expect(await ledger()).toEqual(before);
		expect(
			await prisma.userItems.findUnique({ where: { itemId_userId: { itemId: custodyItemId, userId: buyer.user.id } } })
		).toMatchObject({
			quantity: 1
		});
	});

	it('325B-c: an ambiguous historical offer whose evidence is already gone stays intact and unclaimable', async () => {
		const winner = await marketPlayer('K325cWinner');
		const offer = await prisma.offer.create({
			data: {
				sellerId: null,
				sellerName: 'Historical Seller',
				dinozId: null,
				dinozDetails: JSON.stringify({ name: 'Vanished' }),
				endDate: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
				total: 1_000,
				status: OfferStatus.CLAIMED,
				items: { create: [{ itemId: 1, quantity: 2, isIngredient: false }] },
				bids: { create: [{ userId: winner.user.id, userName: winner.user.name, value: 3 }] }
			}
		});
		const before = await ledger();

		await purgeOldGameLogs(); // nothing to purge: its temporary evidence disappeared long ago

		expect((await claim(winner.user, offer.id)).statusCode).toBe(400);
		expect(await prisma.offerItem.count({ where: { offerId: offer.id } })).toBe(1);
		expect(await ledger()).toEqual(before);
	});

	it('325B-d: real custody keeps its evidence across purges, account deletion and repeated claims', async () => {
		const seller = await marketPlayer('K325dSeller');
		const buyer = await marketPlayer('K325dBuyer');
		const dinoz = await marketDinoz(seller.user);
		await prisma.userIngredients.create({ data: { userId: seller.user.id, ingredientId: 1, quantity: 2 } });
		expect(
			(
				await publish(seller.user, {
					total: MARKET_MIN_VALUE,
					dinozId: dinoz.id,
					ingredients: [{ ingredientId: 1, quantity: 2 }]
				})
			).statusCode
		).toBe(200);
		const offer = await latestOfferOf(seller.user.id);
		expect((await bid(buyer.user, offer.id, minimumMarketBid)).statusCode).toBe(200);
		await endOffer(offer.id);
		await prisma.dinoz.delete({ where: { id: dinoz.id } });
		expect((await claim(buyer.user, offer.id)).statusCode).toBe(200);
		const tickets = await wallet(buyer.user.id, MoneyType.TREASURE_TICKET);
		expect((await deleteAccount(seller.user)).statusCode).toBe(200);
		await ageTemporaryLogs();

		await purgeOldGameLogs();

		expect(await logsOf(offer.id)).toBeGreaterThanOrEqual(2); // OfferBid + missingDinozRefund settlement
		expect((await claim(buyer.user, offer.id)).statusCode).toBe(400);
		expect(await wallet(buyer.user.id, MoneyType.TREASURE_TICKET)).toBe(tickets);
		expect(
			await prisma.offerItem.findMany({ where: { offerId: offer.id }, select: { quantity: true, isIngredient: true } })
		).toEqual([{ quantity: 2, isIngredient: true }]);
	});
});

describe('326B: administrative wallet adjustments (prepared for M1.C, not executed)', () => {
	const adjust = (admin: TestUser, targetId: string, payload: object) =>
		call(admin, 'POST', `/api/admin/user/${targetId}/wallets/update`, payload);

	it('326B-a: gold and ticket adjustments commit together with exactly one AUDIT log each', async () => {
		const admin = await createTestUser({ name: 'A326aAdmin', role: 'ADMIN' });
		const { user: target } = await marketPlayer('A326aTarget');
		const gold = await wallet(target.id, MoneyType.GOLD);
		const tickets = await wallet(target.id, MoneyType.TREASURE_TICKET);

		expect((await adjust(admin, target.id, { type: MoneyType.GOLD, operation: 'add', amount: 100 })).statusCode).toBe(
			204
		);
		expect(
			(await adjust(admin, target.id, { type: MoneyType.TREASURE_TICKET, operation: 'remove', amount: 1 })).statusCode
		).toBe(204);

		expect(await wallet(target.id, MoneyType.GOLD)).toBe(gold + 100);
		expect(await wallet(target.id, MoneyType.TREASURE_TICKET)).toBe(Math.max(0, tickets - 1));
		expect(
			await prisma.gameLog.count({ where: { type: GameLogType.AdminAddMoney, userId: target.id, retention: 'AUDIT' } })
		).toBe(1);
		expect(
			await prisma.gameLog.count({
				where: { type: GameLogType.AdminRemoveMoney, userId: target.id, retention: 'AUDIT' }
			})
		).toBe(1);
	});

	it('326B-b: a failed log rolls the adjustment back', async () => {
		const admin = await createTestUser({ name: 'A326bAdmin', role: 'ADMIN' });
		const { user: target } = await marketPlayer('A326bTarget');
		const gold = await wallet(target.id, MoneyType.GOLD);
		vi.mocked(gameLogController.createGameLog).mockRejectedValueOnce(new Error('injected log failure'));

		expect(
			(await adjust(admin, target.id, { type: MoneyType.GOLD, operation: 'add', amount: 50 })).statusCode
		).toBeGreaterThanOrEqual(500);

		expect(await wallet(target.id, MoneyType.GOLD)).toBe(gold);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.AdminAddMoney } })).toBe(0);
	});

	it('326B-c: a failed adjustment writes no success log', async () => {
		const admin = await createTestUser({ name: 'A326cAdmin', role: 'ADMIN' });
		const target = await createTestUser({ name: 'A326cTarget', withWallets: false });

		expect(
			(await adjust(admin, target.id, { type: MoneyType.TREASURE_TICKET, operation: 'remove', amount: 1 })).statusCode
		).toBeGreaterThanOrEqual(500);

		expect(await prisma.gameLog.count({ where: { type: GameLogType.AdminRemoveMoney } })).toBe(0);
	});

	it.each(['PLAYER', 'MODERATOR'] as const)('326B-d: a %s cannot adjust wallets', async role => {
		const actor = await createTestUser({ name: `A326d${role}`, role });
		const { user: target } = await marketPlayer(`A326dTarget${role}`);
		const gold = await wallet(target.id, MoneyType.GOLD);

		expect((await adjust(actor, target.id, { type: MoneyType.GOLD, operation: 'add', amount: 10 })).statusCode).toBe(
			403
		);

		expect(await wallet(target.id, MoneyType.GOLD)).toBe(gold);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.AdminAddMoney } })).toBe(0);
	});

	it('326B-e: an adjustment queued behind a market bid of the same account is serialized and conserves tickets', async () => {
		const admin = await createTestUser({ name: 'A326eAdmin', role: 'ADMIN' });
		const { user: seller } = await marketPlayer('A326eSeller');
		const bidder = await marketPlayer('A326eBidder');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		const before = await ledger();
		await withAdvisoryBarrier([gameplay(bidder.user)], async holder => {
			const placed = await startQueuedWithResponseEvidence(holder, gameplay(bidder.user), 1, () =>
				bid(bidder.user, offer.id, minimumMarketBid)
			);
			const adjusted = await startQueuedWithResponseEvidence(holder, gameplay(bidder.user), 2, () =>
				adjust(admin, bidder.user.id, { type: MoneyType.TREASURE_TICKET, operation: 'add', amount: 5 })
			);
			await holder.release();
			expect(await statusCodes(placed.result, adjusted.result)).toEqual([200, 204]);
		});
		// Bid escrow is counted in the ledger; only the administrative +5 changes the total.
		expect((await ledger()).tickets).toBe(before.tickets + 5);
		expect(await prisma.gameLog.count({ where: { type: GameLogType.AdminAddMoney, userId: bidder.user.id } })).toBe(1);
		expect(await prisma.offerBid.count({ where: { offerId: offer.id } })).toBe(1);
	});
});

// Use the location-restricted item exercised by shop-purchase.test.ts.
async function forgePurchaseFixture(name: string) {
	const shop = shopListV2.FORGE_SHOP;
	const shield = itemList[Item.REFRIGERATED_SHIELD];
	const item = shop.listItemsSold.find(sold => sold.id === shield.itemId);
	if (!item) throw new Error('REFRIGERATED_SHIELD is expected to be sold in FORGE_SHOP');

	const user = await createTestUser({ name });
	const presence = await createTestDinoz({ userId: user.id, placeId: shop.placeId, canRename: false });
	const purchase = () =>
		purchaseItemWithGold({
			userId: user.id,
			itemId: item.id,
			quantity: 1,
			unitPrice: item.price,
			maxQuantity: shield.maxQuantity,
			shop
		});
	return { user, presence, item, purchase };
}

describe('327B: selling restrictions and shop requirements (prepared for M1.C, not executed)', () => {
	it('327B-a: a listed Dinoz stays where it is listed when a move is attempted', async () => {
		const { user: seller } = await marketPlayer('M327aSeller');
		const dinoz = await marketDinoz(seller);
		await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);

		const response = await call(seller, 'PUT', '/api/dinoz/move', { dinozId: dinoz.id, placeId: PlaceEnum.DINOVILLE });

		expect(response.statusCode).toBe(400); // 330B
		expect(response.json().code).toBe('invalidDinozState');
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			placeId: PlaceEnum.PLACE_DU_MARCHE,
			state: DinozState.selling
		});
	});

	it('327B-b: the restriction is individual: another Dinoz of the account can still form a group', async () => {
		const { user: seller } = await marketPlayer('M327bSeller');
		const listed = await marketDinoz(seller);
		const leader = await marketDinoz(seller);
		const follower = await marketDinoz(seller);
		await listDinoz(seller, listed.id, MARKET_MIN_VALUE);

		expect((await follow(seller, listed.id, leader.id)).statusCode).toBe(400);
		expect((await follow(seller, follower.id, listed.id)).statusCode).toBe(400);
		expect((await follow(seller, follower.id, leader.id)).statusCode).toBe(200);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: follower.id } })).toMatchObject({ leaderId: leader.id });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: listed.id } })).toMatchObject({ leaderId: null });
	});

	it('327B-c: a purchase queued while its only Dinoz leaves the shop is refused without debit', async () => {
		const { user: buyer, presence, item, purchase } = await forgePurchaseFixture('M327cBuyer');
		const gold = await wallet(buyer.id, MoneyType.GOLD);
		await withAdvisoryBarrier([gameplay(buyer)], async holder => {
			const buying = await startQueuedWithResponseEvidence(holder, gameplay(buyer), 1, purchase);
			// Concurrent committed writer: the only Dinoz at the forge moves away.
			await holder.client.query(`UPDATE "Dinoz" SET "placeId" = $1 WHERE id = $2`, [PlaceEnum.DINOVILLE, presence.id]);
			await holder.release();
			await expect(buying.result).rejects.toThrow("You don't have any dinoz at the shop's location");
		});
		expect(await wallet(buyer.id, MoneyType.GOLD)).toBe(gold);
		expect(await prisma.userItems.count({ where: { userId: buyer.id, itemId: item.id } })).toBe(0);
	});
});

describe('330B: a listed Dinoz cannot move (prepared for M1.C, not executed)', () => {
	const move = (user: TestUser, dinozId: number, placeId: number) =>
		call(user, 'PUT', '/api/dinoz/move', { dinozId, placeId });
	const syphonGate = Object.values(placeListv2).find(place =>
		place.moves.some(route => route.target === PlaceEnum.APPROCHER_SYPHON)
	);
	const firstNeighbour = (placeId: number) => {
		const place = Object.values(placeListv2).find(candidate => candidate.placeId === placeId);
		if (!place?.moves[0]) throw new Error(`place ${placeId} must have a neighbour`);
		return place.moves[0].target;
	};

	async function snapshot(dinozId: number, userId: string) {
		const dinoz = await prisma.dinoz.findUniqueOrThrow({
			where: { id: dinozId },
			include: { missions: true, items: true }
		});
		return {
			dinoz,
			logs: await prisma.gameLog.count({ where: { OR: [{ dinozId }, { userId }] } }),
			fights: await prisma.fightArchive.count(),
			items: await prisma.userItems.findMany({ where: { userId }, orderBy: { itemId: 'asc' } })
		};
	}

	it('330-a/c: the request is rejected and nothing changes (place, life, experience, missions, items, fights, logs)', async () => {
		const { user: seller } = await marketPlayer('V330aSeller');
		const listed = await marketDinoz(seller);
		await listDinoz(seller, listed.id, MARKET_MIN_VALUE);
		const before = await snapshot(listed.id, seller.id);

		const response = await move(seller, listed.id, firstNeighbour(PlaceEnum.PLACE_DU_MARCHE));

		expect(response.statusCode).toBe(400);
		expect(await snapshot(listed.id, seller.id)).toEqual(before);
	});

	it('330-b: a listed Dinoz next to the Syphon keeps its life', async () => {
		if (!syphonGate) throw new Error('a place leading to the Syphon is required');
		const { user: seller } = await marketPlayer('V330bSeller');
		const listed = await marketDinoz(seller);
		await listDinoz(seller, listed.id, MARKET_MIN_VALUE);
		// Legacy placement next to the Syphon (data only) to exercise the deadly route.
		await prisma.dinoz.update({ where: { id: listed.id }, data: { placeId: syphonGate.placeId } });

		expect((await move(seller, listed.id, PlaceEnum.APPROCHER_SYPHON)).statusCode).toBe(400);

		const after = await prisma.dinoz.findUniqueOrThrow({ where: { id: listed.id } });
		expect(after.life).toBe(listed.life);
		expect(after.placeId).toBe(syphonGate.placeId);
		expect(after.state).toBe(DinozState.selling);
	});

	it('330-d: another available Dinoz of the account is not blocked by the listing', async () => {
		const { user: seller, presence } = await marketPlayer('V330dSeller');
		const listed = await marketDinoz(seller);
		await listDinoz(seller, listed.id, MARKET_MIN_VALUE);

		const response = await move(seller, presence.id, firstNeighbour(PlaceEnum.PLACE_DU_MARCHE));

		expect(response.statusCode).toBe(200); // the move itself follows the ordinary rules (fights may happen)
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: listed.id } })).toMatchObject({
			placeId: PlaceEnum.PLACE_DU_MARCHE,
			state: DinozState.selling
		});
	});

	it('330-e: publication queued before the move wins; the move is rejected', async () => {
		const { user: seller } = await marketPlayer('V330eSeller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			const moved = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				move(seller, dinoz.id, firstNeighbour(PlaceEnum.PLACE_DU_MARCHE))
			);
			await holder.release();
			expect(await statusCodes(published.result, moved.result)).toEqual([200, 400]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			placeId: PlaceEnum.PLACE_DU_MARCHE,
			state: DinozState.selling
		});
	});

	it('330-f: a move queued before publication decides the outcome by where the Dinoz ends up', async () => {
		const { user: seller } = await marketPlayer('V330fSeller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const moved = await startQueued(holder, gameplay(seller), 1, () =>
				move(seller, dinoz.id, firstNeighbour(PlaceEnum.PLACE_DU_MARCHE))
			);
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				publish(seller, { dinozId: dinoz.id, total: MARKET_MIN_VALUE })
			);
			await holder.release();
			expect((await moved.result).statusCode).toBe(200);
			const after = await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } });
			// A lost fight may keep the Dinoz at the market: then publishing is still legitimate.
			const expected = after.placeId === PlaceEnum.PLACE_DU_MARCHE && after.state === DinozState.selling ? 200 : 400;
			expect((await published.result).statusCode).toBe(expected);
			if (expected === 400) expect(after.state).toBeNull();
		});
	});

	it('330-g: once the listing is cancelled legitimately, the Dinoz may move again', async () => {
		const { user: seller } = await marketPlayer('V330gSeller');
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		expect((await cancel(seller, offer.id)).statusCode).toBe(200);

		expect((await move(seller, dinoz.id, firstNeighbour(PlaceEnum.PLACE_DU_MARCHE))).statusCode).toBe(200);
	});

	it('330-h: the clinic protection is unchanged', async () => {
		const { user: owner } = await marketPlayer('V330hOwner');
		const dinoz = await marketDinoz(owner);
		await prisma.dinoz.update({ where: { id: dinoz.id }, data: { state: DinozState.clinic } });

		expect((await move(owner, dinoz.id, firstNeighbour(PlaceEnum.PLACE_DU_MARCHE))).statusCode).toBe(409);
	});
});

describe('334B: administrative teleport and protected purchases (prepared for M1.C, not executed)', () => {
	const teleport = (actor: TestUser, ownerId: string, dinozId: number, placeId: number) =>
		call(actor, 'PATCH', `/api/admin/user/${ownerId}/dinoz/${dinozId}/place`, { placeId });

	it('334-a: a purchase holding the lock completes; the teleport queued behind it then applies', async () => {
		const admin = await createTestUser({ name: 'T334aAdmin', role: 'ADMIN' });
		const { user, presence, item, purchase } = await forgePurchaseFixture('T334aBuyer');
		await withAdvisoryBarrier([gameplay(user)], async holder => {
			const bought = await startQueued(holder, gameplay(user), 1, purchase);
			const moved = await startQueued(holder, gameplay(user), 2, () =>
				teleport(admin, user.id, presence.id, PlaceEnum.DINOVILLE)
			);
			await holder.release();
			await expect(bought.result).resolves.toMatchObject({ totalPrice: item.price });
			expect((await moved.result).statusCode).toBe(200);
		});
		expect(await prisma.userItems.count({ where: { userId: user.id, itemId: item.id } })).toBe(1);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: presence.id } })).toMatchObject({
			placeId: PlaceEnum.DINOVILLE
		});
	});

	it('334-b/c: a teleport holding the lock first makes the queued purchase revalidate and fail with gold and items intact', async () => {
		const admin = await createTestUser({ name: 'T334bAdmin', role: 'ADMIN' });
		const { user, presence, item, purchase } = await forgePurchaseFixture('T334bBuyer');
		const gold = await wallet(user.id, MoneyType.GOLD);
		await withAdvisoryBarrier([gameplay(user)], async holder => {
			const moved = await startQueued(holder, gameplay(user), 1, () =>
				teleport(admin, user.id, presence.id, PlaceEnum.DINOVILLE)
			);
			const bought = await startQueued(holder, gameplay(user), 2, purchase);
			await holder.release();
			expect((await moved.result).statusCode).toBe(200);
			await expect(bought.result).rejects.toThrow("You don't have any dinoz at the shop's location");
		});
		expect(await wallet(user.id, MoneyType.GOLD)).toBe(gold);
		expect(await prisma.userItems.count({ where: { userId: user.id, itemId: item.id } })).toBe(0);
	});

	it.each(['PLAYER', 'MODERATOR'] as const)('334-e: a %s cannot teleport', async role => {
		const actor = await createTestUser({ name: `T334e${role}`, role });
		const { user, presence } = await marketPlayer(`T334eOwner${role}`);

		expect((await teleport(actor, user.id, presence.id, PlaceEnum.DINOVILLE)).statusCode).toBe(403);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: presence.id } })).toMatchObject({
			placeId: PlaceEnum.PLACE_DU_MARCHE
		});
	});

	it('334-f: a teleport on another account is not blocked by this account lock', async () => {
		const admin = await createTestUser({ name: 'T334fAdmin', role: 'ADMIN' });
		const { user: locked } = await marketPlayer('T334fLocked');
		const { user: other, presence } = await marketPlayer('T334fOther');
		await withAdvisoryBarrier([gameplay(locked)], async () => {
			expect((await teleport(admin, other.id, presence.id, PlaceEnum.DINOVILLE)).statusCode).toBe(200);
		});
	});

	it('334-g: a teleport naming the wrong owner changes nothing', async () => {
		const admin = await createTestUser({ name: 'T334gAdmin', role: 'ADMIN' });
		const { user: owner, presence } = await marketPlayer('T334gOwner');
		const { user: stranger } = await marketPlayer('T334gStranger');

		expect((await teleport(admin, stranger.id, presence.id, PlaceEnum.DINOVILLE)).statusCode).toBeGreaterThanOrEqual(
			400
		);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: presence.id } })).toMatchObject({
			userId: owner.id,
			placeId: PlaceEnum.PLACE_DU_MARCHE
		});
	});

	it('334-h / 336-a/h: teleporting a listed Dinoz is rejected; sale and custody stay intact and the claim still works', async () => {
		const admin = await createTestUser({ name: 'T334hAdmin', role: 'ADMIN' });
		const { seller, buyer: winner, dinoz, offer } = await endedDinozSaleAtMarketMinimum('T334hSeller', 'T334hBuyer');
		const before = await ledger();

		const response = await teleport(admin, seller.user.id, dinoz.id, PlaceEnum.DINOVILLE);

		expect(response.statusCode).toBe(400); // 336B
		expect(response.json().code).toBe('invalidDinozState');
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.selling,
			placeId: PlaceEnum.PLACE_DU_MARCHE,
			userId: seller.user.id
		});
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
		expect(await ledger()).toEqual(before);
		expect((await claim(winner.user, offer.id)).statusCode).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ userId: winner.user.id });
	});
});

describe('336B: administrators cannot release a market commitment (prepared for M1.C, not executed)', () => {
	const teleport = (actor: TestUser, ownerId: string, dinozId: number, placeId: number) =>
		call(actor, 'PATCH', `/api/admin/user/${ownerId}/dinoz/${dinozId}/place`, { placeId });
	const setState = (actor: TestUser, ownerId: string, dinozId: number, state: DinozState | null) =>
		call(actor, 'PATCH', `/api/admin/user/${ownerId}/dinoz/${dinozId}/state`, { state, stateTimer: null });

	async function snapshot(dinozId: number, offerId: number) {
		return {
			dinoz: await prisma.dinoz.findUniqueOrThrow({ where: { id: dinozId } }),
			offer: await prisma.offer.findUniqueOrThrow({ where: { id: offerId }, include: { items: true, bids: true } }),
			ledger: await ledger()
		};
	}

	it.each([
		['336-b: removing selling', null],
		['336-c: replacing selling by frozen', DinozState.frozen],
		['336-c2: writing selling by hand', DinozState.selling]
	] as const)('%s is rejected with nothing changed', async (_label, state) => {
		const admin = await createTestUser({ name: `S336${String(state)}Admin`, role: 'ADMIN' });
		const { user: seller } = await marketPlayer(`S336${String(state)}Seller`);
		const dinoz = await marketDinoz(seller);
		const offer = await listDinoz(seller, dinoz.id, MARKET_MIN_VALUE);
		const before = await snapshot(dinoz.id, offer.id);

		const response = await setState(admin, seller.id, dinoz.id, state);

		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('invalidDinozState');
		expect(await snapshot(dinoz.id, offer.id)).toEqual(before);
	});

	it('336-d/e: a Dinoz without commitment can still be teleported and change state', async () => {
		const admin = await createTestUser({ name: 'S336deAdmin', role: 'ADMIN' });
		const { user: owner, presence } = await marketPlayer('S336deOwner');

		expect((await teleport(admin, owner.id, presence.id, PlaceEnum.DINOVILLE)).statusCode).toBe(200);
		expect((await setState(admin, owner.id, presence.id, DinozState.frozen)).statusCode).toBe(200);
		expect((await setState(admin, owner.id, presence.id, null)).statusCode).toBe(200);

		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: presence.id } })).toMatchObject({
			placeId: PlaceEnum.DINOVILLE,
			state: null
		});
	});

	it('336-f (order A): publication holding the lock first makes the queued teleport fail without effect', async () => {
		const admin = await createTestUser({ name: 'S336fAAdmin', role: 'ADMIN' });
		const { user: seller } = await marketPlayer('S336fASeller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			const moved = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				teleport(admin, seller.id, dinoz.id, PlaceEnum.DINOVILLE)
			);
			await holder.release();
			expect(await statusCodes(published.result, moved.result)).toEqual([200, 400]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			placeId: PlaceEnum.PLACE_DU_MARCHE,
			state: DinozState.selling
		});
	});

	it('336-f (order B): a teleport holding the lock first makes the queued publication revalidate the new place', async () => {
		const admin = await createTestUser({ name: 'S336fBAdmin', role: 'ADMIN' });
		const { user: seller } = await marketPlayer('S336fBSeller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const moved = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				teleport(admin, seller.id, dinoz.id, PlaceEnum.DINOVILLE)
			);
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			await holder.release();
			expect(await statusCodes(moved.result, published.result)).toEqual([200, 400]);
		});
		expect(await prisma.offer.count({ where: { dinozId: dinoz.id } })).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			placeId: PlaceEnum.DINOVILLE,
			state: null
		});
	});

	it('336-g (order A): publication first makes the queued state change fail without effect', async () => {
		const admin = await createTestUser({ name: 'S336gAAdmin', role: 'ADMIN' });
		const { user: seller } = await marketPlayer('S336gASeller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			const changed = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				setState(admin, seller.id, dinoz.id, DinozState.frozen)
			);
			await holder.release();
			expect(await statusCodes(published.result, changed.result)).toEqual([200, 400]);
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.selling
		});
	});

	it('336-g (order B): a state change first makes the queued publication revalidate the new state', async () => {
		const admin = await createTestUser({ name: 'S336gBAdmin', role: 'ADMIN' });
		const { user: seller } = await marketPlayer('S336gBSeller');
		const dinoz = await marketDinoz(seller);
		await withAdvisoryBarrier([gameplay(seller)], async holder => {
			const changed = await startQueuedWithResponseEvidence(holder, gameplay(seller), 1, () =>
				setState(admin, seller.id, dinoz.id, DinozState.frozen)
			);
			const published = await startQueuedWithResponseEvidence(holder, gameplay(seller), 2, () =>
				publish(seller, { total: MARKET_MIN_VALUE, dinozId: dinoz.id })
			);
			await holder.release();
			expect(await statusCodes(changed.result, published.result)).toEqual([200, 400]);
		});
		expect(await prisma.offer.count({ where: { dinozId: dinoz.id } })).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			state: DinozState.frozen
		});
	});

	it('336-i: a pending offer whose Dinoz lost its selling state is still protected (no historical repair)', async () => {
		const admin = await createTestUser({ name: 'S336iAdmin', role: 'ADMIN' });
		const { seller, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S336iSeller', 'S336iBuyer');
		await prisma.dinoz.update({ where: { id: dinoz.id }, data: { state: null } }); // historical inconsistency
		const before = await snapshot(dinoz.id, offer.id);

		expect((await teleport(admin, seller.user.id, dinoz.id, PlaceEnum.DINOVILLE)).statusCode).toBe(400);
		expect((await setState(admin, seller.user.id, dinoz.id, DinozState.frozen)).statusCode).toBe(400);

		expect(await snapshot(dinoz.id, offer.id)).toEqual(before);
	});

	it('336-i2: a settled CLAIMED offer is not an active commitment', async () => {
		const admin = await createTestUser({ name: 'S336i2Admin', role: 'ADMIN' });
		const { buyer, dinoz, offer } = await endedDinozSaleAtMarketMinimum('S336i2Seller', 'S336i2Buyer');
		expect((await claim(buyer.user, offer.id)).statusCode).toBe(200);

		expect((await teleport(admin, buyer.user.id, dinoz.id, PlaceEnum.DINOVILLE)).statusCode).toBe(200);
		expect((await setState(admin, buyer.user.id, dinoz.id, DinozState.frozen)).statusCode).toBe(200);
	});
});
