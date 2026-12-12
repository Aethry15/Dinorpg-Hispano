import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { RaceEnum } from '@dinorpg/core/models/enums/Race.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { removeAdminDinozStatus } from '../../src/Admin/Controller/adminDinoz.controller.js';
import { addStatusToDinoz, removeStatusFromDinoz } from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { withUserGameplayTransaction } from '../../src/utils/database/userGameplayLock.js';
import { startQueued, withAdvisoryBarrier } from '../helpers/advisoryLockBarrier.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';

const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const minimumBid = Math.ceil(MARKET_MIN_VALUE / 1000);
let server: FastifyInstance;

async function openServer() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}

beforeAll(openServer);
beforeEach(cleanDatabase);
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

type User = Awaited<ReturnType<typeof createTestUser>>;

function api(user: User, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, headers: { cookie: createAuthCookie(server, user) }, payload });
}

function rejected(response: Awaited<ReturnType<typeof api>>, operation: string) {
	expect(response.statusCode, response.body).toBe(409);
	expect(response.json()).toMatchObject({ code: `demyomRestriction.${operation}` });
}

async function market() {
	const seller = await createTestUser({ withTutorial: false });
	const buyer = await createTestUser({ withTutorial: false });
	const dinoz = await createTestDinoz({ userId: seller.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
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
	const publish = () =>
		api(seller, 'PUT', '/api/market/', { dinozId: dinoz.id, items: [], ingredients: [], total: MARKET_MIN_VALUE });
	const bid = (id: number) => api(buyer, 'POST', `/api/market/${id}/bid`, { value: minimumBid });
	const claim = (id: number, user = buyer) => api(user, 'POST', `/api/market/${id}/claim`);
	return { seller, buyer, dinoz, publish, bid, claim };
}

async function wallets(...userIds: string[]) {
	return prisma.userWallet.findMany({ where: { userId: { in: userIds } }, orderBy: { id: 'asc' } });
}

function grantCurse(userId: string, dinozId: number) {
	return withUserGameplayTransaction(userId, tx => addStatusToDinoz(dinozId, curse, tx));
}

async function expire(id: number) {
	await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
	expect(await expireMarketOffer(id)).toBe(true);
}

describe('Demyom curse restrictions', () => {
	it('rejects publication and still rejects after restart while another account trades normally', async () => {
		const f = await market();
		await grantCurse(f.seller.id, f.dinoz.id);
		rejected(await f.publish(), 'sell');
		await server.close();
		await prisma.$disconnect();
		await openServer();
		rejected(await f.publish(), 'sell');
		expect(await prisma.offer.count()).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } })).toMatchObject({
			userId: f.seller.id,
			state: null
		});
		// Only the persisted outcome of a future legitimate cure is prepared.
		await prisma.dinozStatus.delete({ where: { statusId_dinozId: { statusId: curse, dinozId: f.dinoz.id } } });
		const listed = await f.publish();
		expect(listed.statusCode, listed.body).toBe(200);
		const { id } = listed.json();
		expect((await f.bid(id)).statusCode).toBe(200);
		await expire(id);
		expect((await f.claim(id)).statusCode).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } })).toMatchObject({ userId: f.buyer.id });
	});

	it('refuses new bids and ownership transfers for legacy cursed listings without moving assets', async () => {
		const f = await market();
		const listed = await f.publish();
		expect(listed.statusCode, listed.body).toBe(200);
		const { id } = listed.json();
		expect((await f.bid(id)).statusCode).toBe(200);
		await grantCurse(f.seller.id, f.dinoz.id);
		const money = await wallets(f.seller.id, f.buyer.id);
		const beforeBid = await prisma.offerBid.findMany({ where: { offerId: id } });
		rejected(await f.bid(id), 'buy');
		await expire(id);
		const before = await prisma.offer.findUniqueOrThrow({ where: { id } });
		const logCount = await prisma.gameLog.count();
		rejected(await f.claim(id), 'buy');
		rejected(await f.claim(id, f.seller), 'sell');
		expect(await wallets(f.seller.id, f.buyer.id)).toEqual(money);
		expect(await prisma.offerBid.findMany({ where: { offerId: id } })).toEqual(beforeBid);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id } })).toEqual(before);
		expect(await prisma.gameLog.count()).toBe(logCount);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } })).toMatchObject({
			userId: f.seller.id,
			state: 'selling'
		});
	});

	it('allows a seller to recover a cursed legacy listing without a buyer', async () => {
		const f = await market();
		const listed = await f.publish();
		expect(listed.statusCode, listed.body).toBe(200);
		const { id } = listed.json();
		await grantCurse(f.seller.id, f.dinoz.id);
		await expire(id);
		expect((await f.claim(id, f.seller)).statusCode).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } })).toMatchObject({
			userId: f.seller.id,
			state: null
		});
		expect(await prisma.dinozStatus.count({ where: { dinozId: f.dinoz.id, statusId: curse } })).toBe(1);
	});

	it('observes curse persistence and publication queued on the same account lock', async () => {
		const f = await market();
		const lock = { kind: 'gameplay', userId: f.seller.id } as const;
		await withAdvisoryBarrier([lock], async holder => {
			const application = await startQueued(holder, lock, 1, () => grantCurse(f.seller.id, f.dinoz.id));
			const publication = await startQueued(holder, lock, 2, f.publish);
			await holder.release();
			await application.result;
			rejected(await publication.result, 'sell');
		});
		expect(await prisma.offer.count()).toBe(0);
	});

	it('blocks both account deletion paths and keeps account assets and other accounts independent', async () => {
		const f = await market();
		await grantCurse(f.seller.id, f.dinoz.id);
		const money = await wallets(f.seller.id, f.buyer.id);
		const password = { password: TEST_USER_PASSWORD };
		rejected(await api(f.seller, 'POST', '/api/users/me/reset', password), 'reset');
		rejected(await api(f.seller, 'DELETE', '/api/users/me/delete', password), 'delete');
		expect(await wallets(f.seller.id, f.buyer.id)).toEqual(money);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.dinoz.id } })).toMatchObject({ userId: f.seller.id });
		expect((await api(f.buyer, 'POST', '/api/users/me/reset', password)).statusCode).toBe(200);
		expect(await prisma.dinozStatus.count({ where: { dinozId: f.dinoz.id, statusId: curse } })).toBe(1);
	});

	it('refuses reincarnation and generic removal, then restores ordinary eligibility after the curse is lifted', async () => {
		const user = await createTestUser({ withTutorial: false });
		const dinoz = await createTestDinoz({
			userId: user.id,
			raceId: RaceEnum.PIGMOU,
			level: 40,
			display: '1912345678901234'
		});
		await prisma.ranking.update({ where: { userId: user.id }, data: { dinozCount: 1, points: 40, average: 40 } });
		await prisma.dinozSkills.create({ data: { dinozId: dinoz.id, skillId: Skill.REINCARNATION } });
		await grantCurse(user.id, dinoz.id);
		const reincarnate = (keepSeed: boolean) => api(user, 'PUT', `/api/dinoz/reincarnate/${dinoz.id}`, { keepSeed });
		const money = await wallets(user.id);
		rejected(await reincarnate(true), 'reincarnate');
		rejected(await reincarnate(false), 'reincarnate');
		await expect(removeStatusFromDinoz(dinoz.id, curse)).rejects.toMatchObject({
			code: 'demyomRestriction.removeStatus'
		});
		await expect(removeAdminDinozStatus(user.id, dinoz.id, curse)).rejects.toMatchObject({
			code: 'demyomRestriction.removeStatus'
		});
		expect(await wallets(user.id)).toEqual(money);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ level: 40 });
		await prisma.dinozStatus.delete({ where: { statusId_dinozId: { statusId: curse, dinozId: dinoz.id } } });
		const result = await reincarnate(false);
		expect(result.statusCode, result.body).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({ level: 1 });
	});
});
