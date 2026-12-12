import { randomUUID } from 'node:crypto';

import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { expireMarketOffer } from '../../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { startQueued, withAdvisoryBarrier } from '../../helpers/advisoryLockBarrier.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
afterAll(async () => server.close());
beforeEach(cleanDatabase);

function request(
	user: Awaited<ReturnType<typeof createTestUser>>,
	method: InjectOptions['method'],
	url: string,
	payload?: object
) {
	return server.inject({ method, url: '/api' + url, payload, headers: { cookie: createAuthCookie(server, user) } });
}

async function party(placeId = PlaceEnum.PYLONES_DE_MAGNETITES) {
	const user = await createTestUser({ withTutorial: false });
	const create = () => createTestDinoz({ userId: user.id, placeId, canRename: false, life: 40 });
	const leader = await create();
	const follower = await create();
	const outsider = await create();
	await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: leader.id } });
	return { user, leader, follower, outsider };
}

type Party = Awaited<ReturnType<typeof party>>;
function start(f: Party) {
	return request(f.user, 'POST', '/dungeon/mt/start', { leaderDinozId: f.leader.id });
}

async function open(f: Party) {
	const response = await start(f);
	expect(response.statusCode, response.body).toBe(201);
}

function expectCode(
	response: { statusCode: number; body: string; json(): { code: string } },
	status: number,
	code: string
) {
	expect(response.statusCode, response.body).toBe(status);
	expect(response.json().code).toBe(code);
}

describe('J7.2-A active expedition membership', () => {
	it('blocks joining, leaving, changing leader and disbanding, while another account can manage its group', async () => {
		const f = await party();
		await open(f);
		for (const url of [
			`/dinoz/${f.outsider.id}/follow/${f.leader.id}`,
			`/dinoz/${f.follower.id}/unfollow`,
			`/dinoz/${f.follower.id}/change/${f.leader.id}`,
			`/dinoz/${f.leader.id}/disband`
		])
			expectCode(await request(f.user, 'POST', url), 409, 'dungeonActionBlocked');
		expect((await prisma.dinoz.findUniqueOrThrow({ where: { id: f.follower.id } })).leaderId).toBe(f.leader.id);
		expect((await prisma.dinoz.findUniqueOrThrow({ where: { id: f.outsider.id } })).leaderId).toBeNull();
		const other = await party();
		const response = await request(other.user, 'POST', `/dinoz/${other.follower.id}/unfollow`);
		expect(response.statusCode, response.body).toBeLessThan(300);
	});

	it('blocks exterior movement, actions, rest and combat before consuming state', async () => {
		const f = await party();
		await open(f);
		const before = await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } });
		expectCode(
			await request(f.user, 'PUT', '/dinoz/move', { dinozId: f.leader.id, placeId: PlaceEnum.DINOVILLE }),
			409,
			'dungeonActionBlocked'
		);
		expectCode(await request(f.user, 'POST', `/dinoz/${f.leader.id}/rest`), 403, 'dungeonHealingBlocked');
		expectCode(await request(f.user, 'POST', `/dinoz/${f.leader.id}/irma`), 409, 'useDungeonIrma');
		expectCode(await request(f.user, 'GET', `/dinoz/dig/${f.leader.id}`), 409, 'dungeonActionBlocked');
		expectCode(await request(f.user, 'PUT', `/gather/${f.leader.id}`, { type: 'test' }), 409, 'dungeonActionBlocked');
		expectCode(
			await request(f.user, 'PUT', `/fight/${f.leader.id}`, { dinozId: f.leader.id, operationId: randomUUID() }),
			409,
			'dungeonActionBlocked'
		);
		expect(await prisma.directFightReceipt.count()).toBe(0);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toEqual(before);
	});

	it('blocks administrative changes on a legacy run still attached to the former leader', async () => {
		const f = await party();
		await open(f);
		await prisma.$transaction([
			prisma.dinoz.update({ where: { id: f.follower.id }, data: { leaderId: null } }),
			prisma.dinoz.update({ where: { id: f.leader.id }, data: { leaderId: f.follower.id } })
		]);
		const admin = await createTestUser({ role: 'ADMIN' });
		const base = `/admin/user/${f.user.id}/dinoz/${f.follower.id}`;
		expectCode(
			await request(admin, 'PATCH', base + '/place', { placeId: PlaceEnum.DINOVILLE }),
			409,
			'dungeonActionBlocked'
		);
		expectCode(
			await request(admin, 'PATCH', base + '/leader', { leaderId: f.outsider.id }),
			409,
			'dungeonActionBlocked'
		);
		const legacy = await prisma.mtDungeonRun.findFirstOrThrow({ where: { userId: f.user.id } });
		expect(legacy.leaderDinozId).toBe(f.leader.id);
	});

	it.each(['follow', 'leader', 'move', 'fight'] as const)(
		'queues opening ahead of exterior %s under the account lock',
		async action => {
			const f = await party();
			const perform = {
				follow: () => request(f.user, 'POST', `/dinoz/${f.outsider.id}/follow/${f.leader.id}`),
				leader: () => request(f.user, 'POST', `/dinoz/${f.follower.id}/change/${f.leader.id}`),
				move: () => request(f.user, 'PUT', '/dinoz/move', { dinozId: f.leader.id, placeId: PlaceEnum.DINOVILLE }),
				fight: () =>
					request(f.user, 'PUT', `/fight/${f.leader.id}`, { dinozId: f.leader.id, operationId: randomUUID() })
			}[action];
			const key = { kind: 'gameplay', userId: f.user.id } as const;
			const [started, exterior] = await withAdvisoryBarrier([key], async holder => {
				const one = await startQueued(holder, key, 1, () => start(f));
				const two = await startQueued(holder, key, 2, perform);
				await holder.release();
				return Promise.all([one.result, two.result]);
			});
			expect(started.statusCode, started.body).toBe(201);
			expectCode(exterior, 409, 'dungeonActionBlocked');
			expect(await prisma.mtDungeonRun.count({ where: { userId: f.user.id } })).toBe(1);
		}
	);

	it('allows an actual healing item on an original Steppes healing tile', async () => {
		const f = await party();
		await open(f);
		const archive = getMtDungeonArchive();
		const tile = archive.definition('stepp').stages.flatMap((_, stage) => {
			const mapId = 'stepp_' + stage;
			return archive
				.configuration(mapId)
				.map.levels.flatMap((level, l) =>
					level.rooms.flatMap(room =>
						room.item?.kind === 'IHeal' ? [{ mapId, l, x: room.item.x, y: room.item.y }] : []
					)
				);
		})[0];
		if (!tile) throw new Error('Expected Steppes healing tile');
		const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: { userId: f.user.id } });
		await prisma.mtDungeonRun.update({ where: { id: run.id }, data: tile });
		const itemId = itemList[Item.HOT_BREAD].itemId;
		await prisma.userItems.create({ data: { userId: f.user.id, itemId, quantity: 2 } });
		const response = await request(f.user, 'GET', `/inventory/${f.follower.id}/${itemId}`);
		expect(response.statusCode, response.body).toBe(200);
		expect((await prisma.dinoz.findUniqueOrThrow({ where: { id: f.follower.id } })).life).toBeGreaterThan(
			f.follower.life
		);
		expect(
			(await prisma.userItems.findUniqueOrThrow({ where: { itemId_userId: { itemId, userId: f.user.id } } })).quantity
		).toBe(1);
	});

	it('allows a real return from the Steppes entrance and releases the group guard', async () => {
		const f = await party();
		await open(f);
		const point = getMtDungeonArchive().configuration('stepp_0').map.start;
		const current = await prisma.mtDungeonRun.findFirstOrThrow({ where: { userId: f.user.id } });
		await prisma.mtDungeonRun.update({
			where: { id: current.id },
			data: {
				locked: true,
				pending: { kind: 'boundary-start', from: { ...point }, to: { ...point }, flag: null, itemValue: null }
			}
		});
		const response = await request(f.user, 'POST', `/dungeon/mt/${f.leader.id}/world/exit`, {
			revision: current.revision
		});
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json().kind).toBe('return');
		expect(await prisma.mtDungeonRun.count({ where: { userId: f.user.id } })).toBe(0);
		const unfollow = await request(f.user, 'POST', `/dinoz/${f.follower.id}/unfollow`);
		expect(unfollow.statusCode, unfollow.body).toBeLessThan(300);
	});

	it('blocks transfer of an already-listed Dinoz with an active legacy run without settling the offer', async () => {
		const seller = await createTestUser({ withTutorial: false });
		const buyer = await createTestUser({ withTutorial: false });
		const dinoz = await createTestDinoz({ userId: seller.id, placeId: PlaceEnum.PLACE_DU_MARCHE, canRename: false });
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
		const offer = await request(seller, 'PUT', '/market/', {
			dinozId: dinoz.id,
			total: MARKET_MIN_VALUE,
			items: [],
			ingredients: []
		});
		expect(offer.statusCode, offer.body).toBe(200);
		const id = offer.json().id;
		const bid = await request(buyer, 'POST', `/market/${id}/bid`, { value: Math.ceil(MARKET_MIN_VALUE / 1000) });
		expect(bid.statusCode, bid.body).toBe(200);
		await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
		expect(await expireMarketOffer(id)).toBe(true);
		await prisma.mtDungeonRun.create({
			data: { userId: seller.id, leaderDinozId: dinoz.id, mapId: 'stepp_0', x: 0, y: 0, l: 0 }
		});
		const before = await prisma.userWallet.findMany({
			where: { userId: { in: [seller.id, buyer.id] } },
			orderBy: [{ userId: 'asc' }, { type: 'asc' }]
		});
		expectCode(await request(buyer, 'POST', `/market/${id}/claim`), 400, 'invalidDinozState');
		expect(await prisma.offer.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'ENDED' });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toMatchObject({
			userId: seller.id,
			state: 'selling'
		});
		expect(
			await prisma.userWallet.findMany({
				where: { userId: { in: [seller.id, buyer.id] } },
				orderBy: [{ userId: 'asc' }, { type: 'asc' }]
			})
		).toEqual(before);
	});
});
