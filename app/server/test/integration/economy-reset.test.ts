import { randomUUID } from 'node:crypto';

import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import bcrypt from 'bcrypt';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import gameConfig from '../../src/config/game.config.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { provisionUserTx } from '../../src/User/Service/provisionUserTx.service.js';
import { startQueued, withAdvisoryBarrier } from '../helpers/advisoryLockBarrier.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';
import { createFixturePlayerSession, startPlayerSession } from '../helpers/player-session.js';

let server: FastifyInstance;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(cleanDatabase);
afterAll(async () => server.close());

const readWallets = (userId: string) =>
	prisma.userWallet.findMany({ where: { userId }, select: { type: true, amount: true }, orderBy: { type: 'asc' } });

const resetWallets = [
	{ type: 'GOLD', amount: 1_000_000 },
	{ type: 'TREASURE_TICKET', amount: gameConfig.general.initialTreasureTicket }
];

const readItems = (userId: string) =>
	prisma.userItems.findMany({
		where: { userId },
		select: { itemId: true, quantity: true },
		orderBy: { itemId: 'asc' }
	});

const welcomeItems = [
	{ itemId: 1, quantity: 50 },
	{ itemId: 2, quantity: 10 },
	{ itemId: 3, quantity: 10 },
	{ itemId: 4, quantity: 10 },
	{ itemId: 5, quantity: 10 },
	{ itemId: 997, quantity: 25 }
];

async function playerWithGold(amount: number) {
	const user = await createTestUser();
	await prisma.userWallet.update({ where: { userId_type: { userId: user.id, type: 'GOLD' } }, data: { amount } });
	return user;
}

function reset(cookie: string, password = TEST_USER_PASSWORD) {
	return server.inject({ method: 'POST', url: '/api/users/me/reset', headers: { cookie }, payload: { password } });
}

describe('initial gold on registration and game reset', () => {
	it.each([true, false])('provisions exactly 1000000 gold with welcomePack=%s', async welcomePack => {
		const passwordHash = await bcrypt.hash(TEST_USER_PASSWORD, 4);
		const user = await prisma.$transaction(tx =>
			provisionUserTx(tx, { name: 'GoldProvisionQA', passwordHash, gameRulesVersion: GAME_RULES_VERSION, welcomePack })
		);
		expect((await readWallets(user.id)).filter(wallet => wallet.type === 'GOLD')).toEqual([
			{ type: 'GOLD', amount: 1_000_000 }
		]);
	});

	it('restores the verified signup pack exactly and removes old balances and unrelated items', async () => {
		const passwordHash = await bcrypt.hash(TEST_USER_PASSWORD, 4);
		const user = await prisma.$transaction(tx =>
			provisionUserTx(tx, {
				name: 'PackResetQA',
				passwordHash,
				gameRulesVersion: GAME_RULES_VERSION,
				welcomePack: true
			})
		);
		const wallets = await readWallets(user.id);
		const items = await readItems(user.id);
		expect(items).toEqual(welcomeItems);
		expect(wallets).toEqual(resetWallets);
		await prisma.userWallet.updateMany({ where: { userId: user.id }, data: { amount: 123 } });
		await prisma.userItems.updateMany({ where: { userId: user.id }, data: { quantity: 99 } });
		await prisma.userItems.create({ data: { userId: user.id, itemId: 6, quantity: 1 } });
		const result = await reset(await createFixturePlayerSession(user.id));
		expect(result.statusCode, result.body).toBe(200);
		expect(await readWallets(user.id)).toEqual(wallets);
		expect(await readItems(user.id)).toEqual(items);
	});

	it.each([75_000, 1_450_000])('replaces the previous balance of %s with exactly 1000000', async amount => {
		const user = await playerWithGold(amount);
		await prisma.userRewards.create({ data: { userId: user.id, rewardId: Reward.FOUNDER_GEM } });
		const result = await reset(await createFixturePlayerSession(user.id));
		expect(result.statusCode, result.body).toBe(200);
		expect(await readWallets(user.id)).toEqual(resetWallets);
		expect(await readItems(user.id)).toEqual(welcomeItems);
		expect(await prisma.userScenario.count({ where: { userId: user.id } })).toBe(0);
		expect(await prisma.userRewards.count({ where: { userId: user.id, rewardId: Reward.FOUNDER_GEM } })).toBe(1);
	});

	it('serializes two overlapping resets and leaves a single 1000000 gold wallet', async () => {
		const user = await playerWithGold(75_000);
		const cookie = await createFixturePlayerSession(user.id);
		const lock = { kind: 'gameplay', userId: user.id } as const;
		const [first, second] = await withAdvisoryBarrier([lock], async holder => {
			const one = await startQueued(holder, lock, 1, () => reset(cookie));
			const two = await startQueued(holder, lock, 2, () => reset(cookie));
			await holder.release('commit');
			return Promise.all([one.result, two.result]);
		});
		expect(first.statusCode, first.body).toBe(200);
		expect(second.statusCode, second.body).toBe(200);
		expect(await readWallets(user.id)).toEqual(resetWallets);
		expect(await readItems(user.id)).toEqual(welcomeItems);
	});

	it('leaves the same wallet balances after retrying a successful request', async () => {
		const user = await playerWithGold(450_000);
		const cookie = await createFixturePlayerSession(user.id);
		for (let attempt = 0; attempt < 2; attempt++) {
			const result = await reset(cookie);
			expect(result.statusCode, result.body).toBe(200);
			expect(await readWallets(user.id)).toEqual(resetWallets);
			expect(await readItems(user.id)).toEqual(welcomeItems);
		}
	});

	it('rejects a reset with the wrong password and preserves wallets and tutorial', async () => {
		const user = await playerWithGold(75_000);
		const before = await readWallets(user.id);
		await prisma.userItems.create({ data: { userId: user.id, itemId: 997, quantity: 7 } });
		const cookie = await createFixturePlayerSession(user.id);
		const result = await reset(cookie, 'wrong-password');
		expect(result.statusCode).toBe(400);
		expect(result.json().code).toBe('invalidConfirmation');
		expect(await readItems(user.id)).toEqual([{ itemId: 997, quantity: 7 }]);
		expect(await readWallets(user.id)).toEqual(before);
		expect(await prisma.userScenario.findMany({ where: { userId: user.id } })).toEqual(user.scenarios);
	});

	it('keeps the existing nonstarting balance after normal logins', async () => {
		const user = await playerWithGold(75_000);
		const before = await readWallets(user.id);
		await startPlayerSession(server, user.name);
		await startPlayerSession(server, user.name);
		expect(await readWallets(user.id)).toEqual(before);
	});

	it('preserves the bank receipt and weekly purchase limit across a reset', async () => {
		const user = await playerWithGold(75_000);
		const operationId = randomUUID();
		const cookie = await createFixturePlayerSession(user.id);
		const buy = (quantity: number, id: string) =>
			server.inject({
				method: 'POST',
				url: '/api/bank/treasure-tickets/buy',
				headers: { cookie },
				payload: { quantity, operationId: id }
			});

		expect((await buy(50, operationId)).statusCode).toBe(200);
		expect((await reset(cookie)).statusCode).toBe(200);
		expect((await buy(50, operationId)).statusCode).toBe(200);
		const refused = await buy(1, randomUUID());
		expect(refused.statusCode).toBe(400);
		expect(refused.json().code).toBe('bankWeeklyPurchaseLimit');
		expect(await readWallets(user.id)).toEqual(resetWallets);
		expect(await prisma.bankExchangeReceipt.count({ where: { accountId: user.id } })).toBe(1);
	});
});
