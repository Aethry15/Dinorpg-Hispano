import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { DinozState, OfferStatus } from '../../../prisma/index.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { createFixturePlayerSession } from '../helpers/player-session.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';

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

async function createPendingOffer(userId: string, status: OfferStatus, endDate: Date) {
	const seller = await createTestUser({ name: `PendingSeller-${status}-${endDate.getTime()}` });
	const offer = await prisma.offer.create({
		data: { sellerId: seller.id, sellerName: seller.name, endDate, total: 1_000, status }
	});
	await prisma.offerBid.create({ data: { offerId: offer.id, userId, userName: 'PendingWinner', value: 1 } });
	return offer;
}

async function reset(user: Awaited<ReturnType<typeof createTestUser>>) {
	return server.inject({
		method: 'POST',
		url: '/api/users/me/reset',
		headers: { cookie: await createFixturePlayerSession(user.id) },
		payload: { password: TEST_USER_PASSWORD }
	});
}

/** Real bid through the API: debits tickets and writes the OfferBid log used as funding evidence (316B). */
async function placeBid(user: Awaited<ReturnType<typeof createTestUser>>, offerId: number, value: number) {
	const response = await server.inject({
		method: 'POST',
		url: `/api/market/${offerId}/bid`,
		headers: { cookie: await createFixturePlayerSession(user.id) },
		payload: { value }
	});
	expect(response.statusCode).toBe(200);
}

async function claim(user: Awaited<ReturnType<typeof createTestUser>>, offerId: number) {
	return server.inject({
		method: 'POST',
		url: `/api/market/${offerId}/claim`,
		headers: { cookie: await createFixturePlayerSession(user.id) }
	});
}

describe('M1.C prepared market/reset integration cases (not run during M1.B.1)', () => {
	it('29: blocks account reset for a winning ENDED purchase without changing the wallet or scenario', async () => {
		const winner = await createTestUser({ name: 'PendingEndedWinner' });
		const scenario = await prisma.userScenario.create({
			data: { userId: winner.id, scenarioKey: 'market-reset-protection', progression: 3, tracking: 0 }
		});
		const offer = await createPendingOffer(winner.id, OfferStatus.ENDED, new Date(Date.now() - 1_000));
		const walletBefore = await prisma.userWallet.findUniqueOrThrow({
			where: { userId_type: { userId: winner.id, type: 'GOLD' } }
		});

		const response = await reset(winner);

		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('pendingMarketPurchaseBeforeReset');
		expect(await prisma.userScenario.findUnique({ where: { id: scenario.id } })).not.toBeNull();
		expect(
			await prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: winner.id, type: 'GOLD' } } })
		).toMatchObject({
			amount: walletBefore.amount
		});
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});
	});

	it('30: blocks a best bidder reset at the exact expiry boundary before the expiry worker runs', async () => {
		const winner = await createTestUser({ name: 'PendingDueWinner' });
		const now = new Date();
		const offer = await createPendingOffer(winner.id, OfferStatus.ONGOING, now);

		const response = await reset(winner);

		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('pendingMarketPurchaseBeforeReset');
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ONGOING
		});
	});

	it('allows reset for a non-expired ongoing offer and removes only that account bid', async () => {
		const winner = await createTestUser({ name: 'PendingFutureWinner' });
		const offer = await createPendingOffer(winner.id, OfferStatus.ONGOING, new Date(Date.now() + 60_000));

		const response = await reset(winner);

		expect(response.statusCode).toBe(200);
		expect(await prisma.offerBid.count({ where: { offerId: offer.id, userId: winner.id } })).toBe(0);
	});

	it('34a: settles a sellerless legacy offer to its funded winner without creating seller proceeds', async () => {
		const winner = await createTestUser({ name: 'SellerlessLegacyWinner' });
		await createTestDinoz({ userId: winner.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
		const winnerTickets = await prisma.userWallet.findUniqueOrThrow({
			where: { userId_type: { userId: winner.id, type: 'TREASURE_TICKET' } }
		});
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
		await placeBid(winner, offer.id, 2);
		await prisma.offer.update({ where: { id: offer.id }, data: { endDate: new Date(Date.now() - 1_000) } });
		await expireMarketOffer(offer.id);

		const response = await claim(winner, offer.id);

		expect(response.statusCode).toBe(200);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.CLAIMED,
			sellerId: null
		});
		expect(
			await prisma.userWallet.findUniqueOrThrow({
				where: { userId_type: { userId: winner.id, type: 'TREASURE_TICKET' } }
			})
		).toMatchObject({ amount: winnerTickets.amount - 2 });
		expect(
			await prisma.userItems.findUnique({ where: { itemId_userId: { itemId: 1, userId: winner.id } } })
		).toMatchObject({
			quantity: 1
		});
		expect(await prisma.userWallet.findMany({ where: { userId: winner.id, type: 'GOLD' } })).toHaveLength(1);
	});

	it('34b: refunds the top funded bid when an advertised Dinoz vanished and keeps residual contents escrowed', async () => {
		const seller = await createTestUser({ name: 'VanishedDinozSeller' });
		const winner = await createTestUser({ name: 'VanishedDinozWinner' });
		await createTestDinoz({ userId: winner.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
		const listedDinoz = await createTestDinoz({ userId: seller.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
		await prisma.dinoz.update({ where: { id: listedDinoz.id }, data: { state: DinozState.selling } });
		const offer = await prisma.offer.create({
			data: {
				sellerId: seller.id,
				sellerName: seller.name,
				dinozId: listedDinoz.id,
				endDate: new Date(Date.now() + 60_000),
				total: 1_000,
				status: OfferStatus.ONGOING,
				items: { create: [{ itemId: 1, quantity: 1, isIngredient: false }] }
			}
		});
		await placeBid(winner, offer.id, 3);
		await prisma.offer.update({ where: { id: offer.id }, data: { endDate: new Date(Date.now() - 1_000) } });
		await expireMarketOffer(offer.id);
		await prisma.dinoz.delete({ where: { id: listedDinoz.id } });
		const ticketBalanceAtClaim = await prisma.userWallet.findUniqueOrThrow({
			where: { userId_type: { userId: winner.id, type: 'TREASURE_TICKET' } }
		});

		const response = await claim(winner, offer.id);

		expect(response.statusCode).toBe(200);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.CLAIMED,
			dinozId: null,
			dinozDetails: expect.any(String)
		});
		expect(
			await prisma.userWallet.findUniqueOrThrow({
				where: { userId_type: { userId: winner.id, type: 'TREASURE_TICKET' } }
			})
		).toMatchObject({ amount: ticketBalanceAtClaim.amount + 3 });
		expect(await prisma.offerItem.count({ where: { offerId: offer.id } })).toBe(1);
		expect(
			await prisma.userItems.findUnique({ where: { itemId_userId: { itemId: 1, userId: winner.id } } })
		).toBeNull();
	});

	it('35a: refuses publishing a Dinoz committed to the current tournament', async () => {
		const seller = await createTestUser({ name: 'TournamentCommittedSeller' });
		const dinoz = await createTestDinoz({ userId: seller.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
		const dojo = await prisma.dojo.create({ data: { userId: seller.id } });
		const tournament = await prisma.tournament.create({
			data: {
				date: new Date(Date.now() - 24 * 60 * 60 * 1000),
				formatName: 'M1B2-test',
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
		await prisma.tournamentTeam.create({
			data: {
				tournamentId: tournament.id,
				dojoId: dojo.id,
				teamCount: 1,
				dinoz: { connect: { id: dinoz.id } }
			}
		});

		const response = await server.inject({
			method: 'PUT',
			url: '/api/market/',
			headers: { cookie: await createFixturePlayerSession(seller.id) },
			payload: { dinozId: dinoz.id, total: 5_000, items: [], ingredients: [] }
		});

		expect(response.statusCode).toBe(400);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ state: null });
		expect(await prisma.offer.count({ where: { sellerId: seller.id } })).toBe(0);
	});
});
