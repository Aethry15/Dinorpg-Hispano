import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getBankWeekStartUtc } from '../../src/Bank/Controller/bank.controller.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';
import { startPlayerSession } from '../helpers/player-session.js';

let app: FastifyInstance;

beforeEach(async () => {
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
});
afterEach(async () => await app.close());

async function user() {
	const account = await createTestUser({
		name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12),
		withTutorial: false
	});
	return { ...account, cookie: await startPlayerSession(app, account.name) };
}

function trade(
	account: Awaited<ReturnType<typeof user>>,
	direction: 'buy' | 'convert',
	quantity: number,
	id = randomUUID()
) {
	return app.inject({
		method: 'POST',
		url: '/api/bank/treasure-tickets/' + direction,
		headers: { cookie: account.cookie },
		payload: { operationId: id, quantity }
	});
}
function wallet(accountId: string, type: 'GOLD' | 'TREASURE_TICKET') {
	return prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: accountId, type } } });
}

describe('Bank R6 on PostgreSQL', () => {
	it('serves fixed prices and confirms 50 tickets with no public quota data or duplicate debit', async () => {
		const account = await user();
		const headers = { cookie: account.cookie };
		const prices = await app.inject({ url: '/api/bank/rate', headers });
		expect(prices.json()).toEqual({ buyGold: 1200, redeemGold: 1000 });
		const initialGold = (await wallet(account.id, 'GOLD')).amount;
		const initialTickets = (await wallet(account.id, 'TREASURE_TICKET')).amount;
		const id = randomUUID();
		const both = await Promise.all([trade(account, 'buy', 50, id), trade(account, 'buy', 50, id)]);
		expect(both.map(r => r.statusCode)).toEqual([200, 200]);
		for (const response of both) {
			expect(response.json()).toEqual({ wallets: { gold: initialGold - 60_000, treasureTicket: initialTickets + 50 } });
		}
		expect((await trade(account, 'buy', 49, id)).statusCode).toBe(409);
		expect((await trade(account, 'buy', 1)).json().code).toBe('bankWeeklyPurchaseLimit');
		const after = await trade(account, 'convert', 3);
		expect(after.statusCode).toBe(200);
		expect(after.json().wallets.gold).toBe(initialGold - 60_000 + 3000);
		expect((await trade(account, 'buy', 1)).json().code).toBe('bankWeeklyPurchaseLimit');
		expect(await prisma.bankExchangeReceipt.count({ where: { accountId: account.id } })).toBe(2);
	});

	it('serializes distinct attempts for the last ticket and isolates another account', async () => {
		const account = await user();
		const other = await user();
		expect((await trade(account, 'buy', 49)).statusCode).toBe(200);
		const requests = await Promise.all([trade(account, 'buy', 1), trade(account, 'buy', 1), trade(other, 'buy', 50)]);
		expect(requests.map(result => result.statusCode).sort()).toEqual([200, 200, 400]);
		const total = await prisma.bankExchangeReceipt.aggregate({
			where: { accountId: account.id, direction: 'BUY' },
			_sum: { quantity: true }
		});
		expect(total._sum.quantity).toBe(50);
	});

	it('excludes confirmed purchases from the preceding UTC week and preserves replay across an app restart', async () => {
		expect(getBankWeekStartUtc(new Date('2026-12-06T23:59:59.999Z')).toISOString()).toBe('2026-11-30T00:00:00.000Z');
		expect(getBankWeekStartUtc(new Date('2026-12-07T00:00:00.000Z')).toISOString()).toBe('2026-12-07T00:00:00.000Z');
		const account = await user();
		const [{ now }] = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
		const prior = getBankWeekStartUtc(new Date(getBankWeekStartUtc(now).getTime() - 1));
		const priorId = randomUUID();
		await prisma.$executeRaw`
			INSERT INTO "BankExchangeReceipt" ("accountId", "operationId", "direction", "quantity",
				"weekStartUtc", "confirmedAt", "unitGold", "goldDelta", "ticketDelta")
			VALUES (${account.id}::uuid, ${priorId}::uuid, 'BUY', 50,
				${prior.toISOString()}::timestamptz, ${prior.toISOString()}::timestamptz, 1200, -60000, 50)
		`;
		const id = randomUUID();
		expect((await trade(account, 'buy', 50, id)).statusCode).toBe(200);
		await app.close();
		app = await buildServer({ startBackgroundJobs: false });
		await app.ready();
		expect((await trade(account, 'buy', 50, priorId)).statusCode).toBe(200);
		expect((await trade(account, 'buy', 50, id)).statusCode).toBe(200);
		expect((await trade(account, 'buy', 1)).json().code).toBe('bankWeeklyPurchaseLimit');
		expect(await prisma.bankExchangeReceipt.count({ where: { accountId: account.id } })).toBe(2);
	});

	it('rolls back a debit if the other wallet cannot hold the full credit, and rejects invalid amounts', async () => {
		const account = await user();
		const gold = await wallet(account.id, 'GOLD');
		const tickets = await wallet(account.id, 'TREASURE_TICKET');
		await prisma.userWallet.update({ where: { id: tickets.id }, data: { amount: 2_147_483_647 } });
		const operationId = randomUUID();
		expect((await trade(account, 'buy', 1, operationId)).json().code).toBe('bankWalletLimit');
		expect((await wallet(account.id, 'GOLD')).amount).toBe(gold.amount);
		expect((await wallet(account.id, 'TREASURE_TICKET')).amount).toBe(2_147_483_647);
		expect(await prisma.bankExchangeReceipt.count({ where: { accountId: account.id } })).toBe(0);
		expect((await trade(account, 'buy', 0)).statusCode).toBe(400);
		expect((await trade(account, 'buy', 1.5)).statusCode).toBe(400);
		await prisma.userWallet.update({ where: { id: gold.id }, data: { amount: 1199 } });
		expect((await trade(account, 'buy', 1, operationId)).json().code).toBe('notEnoughGold');
		expect(await prisma.bankExchangeReceipt.count({ where: { accountId: account.id } })).toBe(0);
	});

	it('allows a historical deposit to be claimed once and rejects new deposits or an unmatured one', async () => {
		const account = await user();
		const past = await prisma.bankSaving.create({
			data: { userId: account.id, amount: 10_000, durationDays: 7, interestRateBps: 1000, unlockAt: new Date(0) }
		});
		const future = await prisma.bankSaving.create({
			data: {
				userId: account.id,
				amount: 10_000,
				durationDays: 30,
				interestRateBps: 5000,
				unlockAt: new Date('2090-01-01')
			}
		});
		const headers = { cookie: account.cookie };
		const startGold = (await wallet(account.id, 'GOLD')).amount;
		const list = await app.inject({ url: '/api/bank/savings', headers });
		expect(list.json()).toEqual({
			savings: expect.arrayContaining([
				expect.objectContaining({ id: past.id, canClaim: true, totalGold: 11_000 }),
				expect.objectContaining({ id: future.id, canClaim: false, totalGold: 15_000 })
			])
		});
		expect(
			(await app.inject({ method: 'POST', url: '/api/bank/savings', headers, payload: { amount: 1, durationDays: 7 } }))
				.statusCode
		).toBe(409);
		const claim = (id: string) => app.inject({ method: 'POST', url: '/api/bank/savings/' + id + '/claim', headers });
		expect((await claim(future.id)).json().code).toBe('bankSavingNotReady');
		const settled = await Promise.all([claim(past.id), claim(past.id)]);
		expect(settled.map(r => r.statusCode).sort()).toEqual([200, 400]);
		expect((await wallet(account.id, 'GOLD')).amount).toBe(startGold + 11_000);
		expect((await prisma.bankSaving.findUniqueOrThrow({ where: { id: future.id } })).claimedAt).toBeNull();
	});

	it.each(['reset', 'delete'] as const)(
		'retains bank receipts when %s intentionally removes old deposits',
		async action => {
			const account = await user();
			const saving = await prisma.bankSaving.create({
				data: {
					userId: account.id,
					amount: 200,
					durationDays: 7,
					interestRateBps: 1000,
					unlockAt: new Date('2090-01-01')
				}
			});
			const id = randomUUID();
			expect((await trade(account, 'buy', 50, id)).statusCode).toBe(200);
			const response = await app.inject({
				method: action === 'delete' ? 'DELETE' : 'POST',
				url: '/api/users/me/' + action,
				headers: { cookie: account.cookie },
				payload: { password: TEST_USER_PASSWORD }
			});
			expect(response.statusCode, response.body).toBeLessThan(300);
			expect(await prisma.bankSaving.findUnique({ where: { id: saving.id } })).toBeNull();
			expect(await prisma.bankExchangeReceipt.count({ where: { accountId: account.id } })).toBe(1);
			if (action === 'reset') {
				account.cookie = await startPlayerSession(app, account.name);
				expect((await trade(account, 'buy', 1)).json().code).toBe('bankWeeklyPurchaseLimit');
				expect((await trade(account, 'buy', 50, id)).statusCode).toBe(200);
			} else {
				expect(await prisma.user.findUnique({ where: { id: account.id } })).toBeNull();
			}
		}
	);
});
