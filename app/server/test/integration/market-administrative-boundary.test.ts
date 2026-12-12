import { randomUUID } from 'node:crypto';

import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { DinozState, MoneyType, OfferStatus, Role } from '../../../prisma/index.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';
import { startPlayerSession } from '../helpers/player-session.js';

type Action = 'addGold' | 'removeTickets' | 'move' | 'clearState' | 'freeze' | 'sell';
type Setup = 'unlisted' | 'listed' | 'pending' | 'claimed' | 'shop';

const scenarios: { id: string; setup: Setup; actions: Action[] }[] = [
	{ id: '326B-a', setup: 'unlisted', actions: ['addGold', 'removeTickets'] },
	{ id: '326B-b', setup: 'unlisted', actions: ['addGold'] },
	{ id: '326B-c', setup: 'unlisted', actions: ['addGold'] },
	{ id: '326B-e', setup: 'listed', actions: ['removeTickets'] },
	{ id: '334-a', setup: 'shop', actions: ['move'] },
	{ id: '334-b/c', setup: 'shop', actions: ['move'] },
	{ id: '334-f', setup: 'unlisted', actions: ['move'] },
	{ id: '334-h / 336-a/h', setup: 'listed', actions: ['move'] },
	{ id: '336-b', setup: 'listed', actions: ['clearState'] },
	{ id: '336-c', setup: 'listed', actions: ['freeze'] },
	{ id: '336-c2', setup: 'unlisted', actions: ['sell'] },
	{ id: '336-d/e', setup: 'unlisted', actions: ['move', 'freeze'] },
	{ id: '336-f (order A)', setup: 'listed', actions: ['move'] },
	{ id: '336-f (order B)', setup: 'unlisted', actions: ['move'] },
	{ id: '336-g (order A)', setup: 'listed', actions: ['freeze'] },
	{ id: '336-g (order B)', setup: 'unlisted', actions: ['freeze'] },
	{ id: '336-i', setup: 'pending', actions: ['clearState'] },
	{ id: '336-i2', setup: 'claimed', actions: ['move'] }
];

let app: Awaited<ReturnType<typeof buildServer>>;
let cookie: string;

function player(role: Role = Role.PLAYER) {
	return createTestUser({ name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12), role });
}

beforeAll(async () => {
	app = await buildServer({ startBackgroundJobs: false });
	await app.ready();
	const actor = await player(Role.ADMIN);
	cookie = await startPlayerSession(app, actor.name);
});

afterAll(async () => app.close());

async function fixture(setup: Setup) {
	const [owner, bidder] = await Promise.all([player(), player()]);
	const dinoz = await createTestDinoz({
		userId: owner.id,
		placeId: setup === 'shop' ? PlaceEnum.FORGES_DU_GTC : PlaceEnum.PLACE_DU_MARCHE
	});
	const userIds = [owner.id, bidder.id];
	await prisma.userItems.createMany({
		data: userIds.map(userId => ({ userId, itemId: Item.PAMPLEBOUM, quantity: 2 }))
	});
	if (setup === 'listed' || setup === 'pending' || setup === 'claimed') {
		const bid = Math.ceil(MARKET_MIN_VALUE / 1000);
		await prisma.$transaction(async tx => {
			if (setup === 'listed') {
				await tx.dinoz.update({ where: { id: dinoz.id }, data: { state: DinozState.selling } });
			}
			await tx.userWallet.update({
				where: { userId_type: { userId: bidder.id, type: MoneyType.TREASURE_TICKET } },
				data: { amount: { decrement: bid } }
			});
			await tx.offer.create({
				data: {
					sellerId: owner.id,
					sellerName: owner.name,
					endDate: new Date(Date.now() + 86_400_000),
					dinozId: dinoz.id,
					total: MARKET_MIN_VALUE,
					status:
						setup === 'listed' ? OfferStatus.ONGOING : setup === 'pending' ? OfferStatus.ENDED : OfferStatus.CLAIMED,
					bids: { create: { userId: bidder.id, userName: bidder.name, value: bid } }
				}
			});
		});
	}
	return { owner, dinoz, userIds };
}

function snapshot(userIds: string[]) {
	const where = { userId: { in: userIds } };
	return Promise.all([
		prisma.userWallet.findMany({ where, orderBy: [{ userId: 'asc' }, { type: 'asc' }] }),
		prisma.dinoz.findMany({ where, orderBy: { id: 'asc' } }),
		prisma.userItems.findMany({ where, orderBy: [{ userId: 'asc' }, { itemId: 'asc' }] }),
		prisma.userIngredients.findMany({ where, orderBy: [{ userId: 'asc' }, { ingredientId: 'asc' }] }),
		prisma.offer.findMany({
			where: { sellerId: { in: userIds } },
			orderBy: { id: 'asc' },
			include: { items: { orderBy: { id: 'asc' } }, bids: { orderBy: { id: 'asc' } } }
		}),
		prisma.gameLog.findMany({ where, orderBy: { id: 'asc' } })
	]);
}

function request(action: Action, accountId: string, dinozId: number) {
	const accountRoute = '/api/admin/user/' + accountId;
	const root = accountRoute + '/dinoz/' + dinozId;
	const headers = { cookie };
	switch (action) {
		case 'addGold':
		case 'removeTickets':
			return app.inject({
				method: 'POST',
				url: accountRoute + '/wallets/update',
				headers,
				payload:
					action === 'addGold'
						? { type: MoneyType.GOLD, operation: 'add', amount: 100 }
						: { type: MoneyType.TREASURE_TICKET, operation: 'remove', amount: 1 }
			});
		case 'move':
			return app.inject({ method: 'PATCH', url: root + '/place', headers, payload: { placeId: PlaceEnum.FORCEBRUT } });
		default:
			return app.inject({
				method: 'PATCH',
				url: root + '/state',
				headers,
				payload: {
					state: action === 'clearState' ? null : action === 'freeze' ? DinozState.frozen : DinozState.selling,
					stateTimer: null
				}
			});
	}
}

it.each(scenarios)(
	'$id rejects the historic mutation and preserves the synthetic account state',
	async ({ setup, actions }) => {
		const { owner, dinoz, userIds } = await fixture(setup);
		const before = await snapshot(userIds);
		for (const action of actions) {
			const response = await request(action, owner.id, dinoz.id);
			expect(response.statusCode).toBe(403);
			expect(response.json()).toMatchObject({ message: 'Forbidden' });
			expect(await snapshot(userIds)).toEqual(before);
		}
	}
);
