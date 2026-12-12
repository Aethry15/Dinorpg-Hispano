import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { createAdminTournamentHandler } from '../../src/Admin/Service/adminTournamentHandler.service.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { TOURNAMENT_INIT_JOB_KEY, TournamentManager } from '../../src/utils/tournamentManager.js';
import { createTestUser } from '../helpers/factories/user.factory.js';
import { startPlayerSession } from '../helpers/player-session.js';

let app: Awaited<ReturnType<typeof buildServer>>;
beforeAll(async () => {
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
});
afterAll(async () => await app.close());

it('does not start another edition by scheduler or force and keeps archived awards and prize pool unchanged', async () => {
	const account = await createTestUser({
		name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12),
		withTutorial: false
	});
	const edition = await prisma.tournament.create({
		data: {
			date: new Date('2025-01-06'),
			formatName: 'qa',
			levelLimit: 50,
			raceMinimum: 0,
			teamRace: '',
			teamSize: 3,
			cashPrice: 15000,
			poison: false,
			itemsAllowed: false
		}
	});
	const marker = await prisma.tournamentRewardPayment.create({
		data: { userId: account.id, tournamentId: edition.id, rank: 1 }
	});
	const before = await prisma.tournament.findMany({ orderBy: { id: 'asc' } });
	const wallets = await prisma.userWallet.findMany({ where: { userId: account.id }, orderBy: { type: 'asc' } });
	await expect(TournamentManager.initTournamentJob(prisma, true, { cashPrice: 12 })).rejects.toThrow(
		'interdojoNewEditionsPaused'
	);
	await expect(createAdminTournamentHandler({ body: { cashPrice: 0 } } as never, {} as never)).rejects.toThrow(
		'interdojoNewEditionsPaused'
	);
	expect(await TournamentManager.HANDLERS[TOURNAMENT_INIT_JOB_KEY]()).toEqual({ disable: true, nextRunAt: null });
	const archive = await app.inject({
		url: '/api/dojo/history/tournament/1',
		headers: { cookie: await startPlayerSession(app, account.name) }
	});
	expect(archive.statusCode).toBe(200);
	expect(await prisma.tournament.findMany({ orderBy: { id: 'asc' } })).toEqual(before);
	expect(
		await prisma.tournamentRewardPayment.findUniqueOrThrow({
			where: { tournamentId_userId: { tournamentId: edition.id, userId: account.id } }
		})
	).toEqual(marker);
	expect(await prisma.userWallet.findMany({ where: { userId: account.id }, orderBy: { type: 'asc' } })).toEqual(
		wallets
	);
});
