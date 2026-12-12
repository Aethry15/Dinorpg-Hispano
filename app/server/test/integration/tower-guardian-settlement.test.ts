import { randomUUID } from 'node:crypto';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import * as fights from '../../src/Fight/Service/fight.service.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import * as tutorial from '../../src/Tutorial/Controller/tutorial.controller.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';
import { startPlayerSession } from '../helpers/player-session.js';

let app: Awaited<ReturnType<typeof buildServer>>;
beforeAll(async () => {
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
});
afterAll(async () => await app.close());

async function party(strong: boolean) {
	const account = await createTestUser({
		name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12),
		withTutorial: false
	});
	const fighter = {
		userId: account.id,
		placeId: PlaceEnum.TOUR_SOMBRE,
		canRename: false,
		...(strong
			? {
					level: 65,
					life: 250,
					maxLife: 250,
					nbrUpFire: 40,
					nbrUpWood: 32,
					nbrUpWater: 30,
					nbrUpLightning: 36,
					nbrUpAir: 40
				}
			: { level: 1, life: 1 })
	};
	const leader = await createTestDinoz(fighter);
	const follower = await createTestDinoz(fighter);
	await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: leader.id } });
	return { account, leader, follower, cookie: await startPlayerSession(app, account.name) };
}

type Party = Awaited<ReturnType<typeof party>>;

function move({ cookie, leader }: Party, id: string) {
	return app.inject({
		method: 'PUT',
		url: '/api/dinoz/move',
		headers: { cookie },
		payload: { operationId: id, dinozId: leader.id, placeId: PlaceEnum.TOUR_SOMBRE_ENTREE }
	});
}

function restore({ cookie, leader }: Party, id: string, kind = 'tower') {
	return app.inject({
		method: 'POST',
		url: '/api/fight/receipt',
		headers: { cookie },
		payload: { kind, dinozId: leader.id, operationId: id }
	});
}

function snapshot({ account }: Party) {
	return Promise.all([
		prisma.dinoz.findMany({
			where: { userId: account.id },
			orderBy: { id: 'asc' },
			select: {
				id: true,
				life: true,
				placeId: true,
				experience: true,
				fight: true,
				leaderId: true,
				status: { where: { statusId: DinozStatusId.SYLVENOIRE_KEY }, select: { statusId: true } }
			}
		}),
		prisma.userWallet.findMany({ where: { userId: account.id }, orderBy: { type: 'asc' } }),
		prisma.userTracking.findMany({ where: { userId: account.id }, orderBy: { stat: 'asc' } })
	]);
}

function deterministicFight() {
	const play = fights.calculateFightVsMonsters;
	return vi
		.spyOn(fights, 'calculateFightVsMonsters')
		.mockImplementation((team, user, place, monsters) => play(team, user, place, monsters, 'r33-tower-qa'));
}

it('commits a real victory, distributes keys and moves the group once for concurrent repeats', async () => {
	const team = await party(true);
	const play = deterministicFight();
	const id = randomUUID();
	const [a, b] = await Promise.all([move(team, id), move(team, id)]);
	expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
	expect(a.json()).toMatchObject({
		result: true,
		place: PlaceEnum.MARAIS_COLLANT,
		statusReward: DinozStatusId.SYLVENOIRE_KEY
	});
	expect(a.json()).toEqual(b.json());
	expect(play).toHaveBeenCalledTimes(1);
	const [dinoz] = await snapshot(team);
	expect(dinoz.every(d => !d.fight && d.placeId === PlaceEnum.MARAIS_COLLANT && d.status.length === 1)).toBe(true);
	expect(
		(await prisma.userTracking.findFirst({ where: { userId: team.account.id, stat: StatTracking.MOVES } }))?.quantity
	).toBe(1);
	expect((await restore(team, id)).json()).toEqual(a.json());
	expect((await restore(team, id, 'ordinary')).statusCode).toBe(409);
	expect((await restore(await party(true), id)).statusCode).toBe(409);
	expect(await prisma.directFightReceipt.count({ where: { userId: team.account.id } })).toBe(1);
});

it('rolls back the victory, wallet, keys, movement and action when settlement is interrupted', async () => {
	const team = await party(true);
	deterministicFight();
	const id = randomUUID();
	const before = await snapshot(team);
	vi.spyOn(tutorial, 'refreshTutorialProgressTx').mockRejectedValueOnce(new Error('Synthetic tower rollback'));
	expect((await move(team, id)).statusCode).toBe(500);
	expect(await snapshot(team)).toEqual(before);
	expect(await prisma.directFightReceipt.findUnique({ where: { operationId: id } })).toBeNull();
	expect((await restore(team, id)).statusCode).toBe(409);
	expect((await move(team, id)).statusCode).toBe(200);
	expect((await restore(team, id)).json().result).toBe(true);
});

it('recovers a real defeat with no keys and preserves the party location after a server restart', async () => {
	const team = await party(false);
	const play = deterministicFight();
	const id = randomUUID();
	const response = await move(team, id);
	expect(response.statusCode).toBe(200);
	expect(response.json()).toMatchObject({ result: false, place: PlaceEnum.TOUR_SOMBRE });
	const [dinoz] = await snapshot(team);
	expect(dinoz.every(d => !d.fight && d.placeId === PlaceEnum.TOUR_SOMBRE && d.status.length === 0)).toBe(true);
	await app.close();
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
	expect((await move(team, id)).json()).toEqual(response.json());
	expect((await restore(team, id)).json()).toEqual(response.json());
	expect(play).toHaveBeenCalledTimes(1);
});

it('rejects a split group before settling', async () => {
	const team = await party(true);
	await prisma.dinoz.update({ where: { id: team.follower.id }, data: { placeId: PlaceEnum.GOUFFRE } });
	const before = await snapshot(team);
	expect((await move(team, randomUUID())).statusCode).toBe(400);
	expect(await snapshot(team)).toEqual(before);
	expect(await prisma.directFightReceipt.count({ where: { userId: team.account.id } })).toBe(0);
});
