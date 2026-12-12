import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { MoneyType } from '../../../prisma/index.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { grantTournamentPrize } from '../../src/utils/tournamentRewards.js';
import { withAdvisoryBarrier } from '../helpers/advisoryLockBarrier.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';
import { startPlayerSession } from '../helpers/player-session.js';

let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
});

afterAll(async () => app.close());

async function fixture() {
	const account = await createTestUser({ name: 'QA' + randomUUID().slice(0, 8), withTutorial: false });
	const tournament = await prisma.tournament.create({ data: { cashPrice: 10_000, teamRace: '1,2' } });
	return { account, input: { tournamentId: tournament.id, userId: account.id, rank: 2, cashPrice: 10_000 } };
}

const receipt = (tournamentId: string, userId: string) =>
	prisma.tournamentRewardPayment.findUniqueOrThrow({ where: { tournamentId_userId: { tournamentId, userId } } });

it.each(['reset', 'delete'] as const)('retains the paid receipt when the account performs %s', async action => {
	const { account, input } = await fixture();
	const saving = await prisma.bankSaving.create({
		data: { userId: account.id, amount: 200, durationDays: 7, interestRateBps: 1000, unlockAt: new Date('2090-01-01') }
	});
	expect(await grantTournamentPrize(input)).toBe(true);
	const paid = await receipt(input.tournamentId, input.userId);
	const response = await app.inject({
		method: action === 'reset' ? 'POST' : 'DELETE',
		url: '/api/users/me/' + action,
		headers: { cookie: await startPlayerSession(app, account.name) },
		payload: { password: TEST_USER_PASSWORD }
	});
	expect(response.statusCode, response.body).toBe(200);
	expect(await prisma.bankSaving.findUnique({ where: { id: saving.id } })).toBeNull();
	expect(await prisma.userItems.count({ where: { userId: input.userId } })).toBe(0);
	const wallet = await prisma.userWallet.findUnique({
		where: { userId_type: { userId: input.userId, type: MoneyType.GOLD } }
	});
	expect(wallet?.amount ?? null).toBe(action === 'reset' ? 100_000 : null);
	expect(await grantTournamentPrize(input)).toBe(false);
	expect(await receipt(input.tournamentId, input.userId)).toEqual(paid);
	expect(await prisma.userItems.count({ where: { userId: input.userId } })).toBe(0);
	expect(
		await prisma.userWallet.findUnique({ where: { userId_type: { userId: input.userId, type: MoneyType.GOLD } } })
	).toEqual(wallet);
});

it('holds paid evidence after the tournament is deleted and after a fresh server instance', async () => {
	const { input } = await fixture();
	expect(await grantTournamentPrize(input)).toBe(true);
	const paid = await receipt(input.tournamentId, input.userId);
	const before = await prisma.userWallet.findMany({ where: { userId: input.userId }, orderBy: { type: 'asc' } });
	await prisma.tournament.delete({ where: { id: input.tournamentId } });
	await app.close();
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
	expect((await app.inject({ url: '/healthcheck' })).statusCode).toBe(200);
	expect(await grantTournamentPrize(input)).toBe(false);
	expect(await receipt(input.tournamentId, input.userId)).toEqual(paid);
	expect(await prisma.userWallet.findMany({ where: { userId: input.userId }, orderBy: { type: 'asc' } })).toEqual(
		before
	);
});

it('rejects new payments when either live entity is missing and records no effects', async () => {
	const { input } = await fixture();
	const before = await prisma.userWallet.findMany({ where: { userId: input.userId }, orderBy: { type: 'asc' } });
	const nonexistentAccount = randomUUID();
	await expect(grantTournamentPrize({ ...input, userId: nonexistentAccount })).rejects.toThrow(
		'Tournament prize requires an existing account'
	);
	await expect(grantTournamentPrize({ ...input, tournamentId: randomUUID() })).rejects.toThrow(
		'Tournament prize requires an existing tournament'
	);
	expect(
		await prisma.tournamentRewardPayment.count({
			where: { OR: [{ userId: input.userId }, { userId: nonexistentAccount }] }
		})
	).toBe(0);
	expect(await prisma.userWallet.findMany({ where: { userId: input.userId }, orderBy: { type: 'asc' } })).toEqual(
		before
	);
	expect(await prisma.userItems.count({ where: { userId: input.userId } })).toBe(0);
	expect(await prisma.notification.count({ where: { userId: input.userId } })).toBe(0);
});

it('waits for a concurrent tournament deletion before rejecting a new payment', async () => {
	const { input } = await fixture();
	const before = await prisma.userWallet.findMany({ where: { userId: input.userId }, orderBy: { type: 'asc' } });
	await withAdvisoryBarrier([{ kind: 'gameplay', userId: input.userId }], async holder => {
		const blocker = await holder.client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
		await holder.client.query('DELETE FROM "Tournament" WHERE id = $1::uuid', [input.tournamentId]);
		const grant = grantTournamentPrize(input);
		grant.catch(() => undefined);
		await expect
			.poll(async () => {
				const { rows } = await holder.control.query<{ waiting: boolean }>(
					`SELECT EXISTS (SELECT FROM pg_stat_activity
					WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE '%FOR KEY SHARE%') AS waiting`,
					[blocker.rows[0].pid]
				);
				return rows[0].waiting;
			})
			.toBe(true);
		await holder.release();
		await expect(grant).rejects.toThrow('Tournament prize requires an existing tournament');
	});
	expect(await prisma.tournamentRewardPayment.count({ where: { userId: input.userId } })).toBe(0);
	expect(await prisma.userWallet.findMany({ where: { userId: input.userId }, orderBy: { type: 'asc' } })).toEqual(
		before
	);
});

it('makes a concurrent tournament deletion wait for payment and keeps the newly committed receipt', async () => {
	const { input } = await fixture();
	await withAdvisoryBarrier([{ kind: 'gameplay', userId: input.userId }], async holder => {
		const blocker = await holder.client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
		await holder.client.query('SELECT amount FROM "UserWallet" WHERE "userId" = $1::uuid AND type = $2 FOR UPDATE', [
			input.userId,
			MoneyType.GOLD
		]);
		const payout = grantTournamentPrize(input);
		payout.catch(() => undefined);
		let payoutPid = 0;
		await expect
			.poll(async () => {
				const { rows } = await holder.control.query<{ pid: number }>(
					`SELECT pid FROM pg_stat_activity
						WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE '%UPDATE%"UserWallet"%'`,
					[blocker.rows[0].pid]
				);
				payoutPid = rows[0]?.pid ?? 0;
				return payoutPid;
			})
			.toBeGreaterThan(0);
		const deletion = prisma.tournament.delete({ where: { id: input.tournamentId } }).then(result => result);
		deletion.catch(() => undefined);
		await expect
			.poll(async () => {
				const { rows } = await holder.control.query<{ waiting: boolean }>(
					`SELECT EXISTS (SELECT FROM pg_stat_activity
						WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE '%DELETE%"Tournament"%') AS waiting`,
					[payoutPid]
				);
				return rows[0].waiting;
			})
			.toBe(true);
		await holder.release();
		expect(await payout).toBe(true);
		await deletion;
	});
	expect(await prisma.tournament.findUnique({ where: { id: input.tournamentId } })).toBeNull();
	expect(await receipt(input.tournamentId, input.userId)).toMatchObject({ rank: input.rank });
	expect(await grantTournamentPrize(input)).toBe(false);
	expect(await prisma.notification.count({ where: { userId: input.userId } })).toBe(1);
});

it('blocks update, delete and truncate from the application role and keeps the receipt intact', async () => {
	const { input } = await fixture();
	expect(await grantTournamentPrize(input)).toBe(true);
	const paid = await receipt(input.tournamentId, input.userId);
	await expect(
		prisma.tournamentRewardPayment.update({
			where: { tournamentId_userId: { tournamentId: input.tournamentId, userId: input.userId } },
			data: { rank: 3 }
		})
	).rejects.toThrow();
	await expect(
		prisma.tournamentRewardPayment.delete({
			where: { tournamentId_userId: { tournamentId: input.tournamentId, userId: input.userId } }
		})
	).rejects.toThrow();
	await expect(
		prisma.$transaction(async tx => {
			await tx.$executeRaw`TRUNCATE TABLE tournament_reward_payment`;
			// Always roll back if the database unexpectedly accepted the command.
			throw new Error('Unexpected successful truncate');
		})
	).rejects.not.toThrow('Unexpected successful truncate');
	expect(await receipt(input.tournamentId, input.userId)).toEqual(paid);
});
