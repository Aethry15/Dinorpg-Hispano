import { JOVEBOZE_ISLAND_DIALOG_ID } from '@dinorpg/core/models/dialogs/data/joveboze.dialog.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { OfferStatus, type Prisma } from '../../../prisma/index.js';
import gameConfig from '../../src/config/game.config.js';
import {
	listAvailableDialogs,
	resumeDialogPhase,
	selectDialogLink,
	startDialog
} from '../../src/Dialog/Service/dialog.service.js';
import * as dinozStatuses from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import { getDinozFightDataRequest } from '../../src/Dinoz/Controller/getDinozFight.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import { readMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { canGoToThisPlace } from '../../src/utils/dinoz/dinozFiche.mapper.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const conditions = vi.hoisted(() => ({ simulateMonisl: false }));

vi.mock(import('../../src/utils/conditions/checkDialogCondition.js'), async importOriginal => {
	const actual = await importOriginal();
	return {
		...actual,
		checkDialogCondition: (
			condition: Parameters<typeof actual.checkDialogCondition>[0],
			context: Parameters<typeof actual.checkDialogCondition>[1]
		) => {
			// Simulate the flag for dialogue evaluation only. The game configuration stays disabled.
			if (!conditions.simulateMonisl) return actual.checkDialogCondition(condition, context);
			return actual.checkDialogCondition(condition, {
				...context,
				world: { ...context.world, activeFeatures: new Set([...context.world.activeFeatures, 'monisl']) }
			});
		}
	};
});

const first = new Date('2026-06-01T12:00:00.000Z');
const second = new Date('2026-06-01T12:15:00.000Z');
type Player = { userId: string; dinozId: number; dialogId: typeof JOVEBOZE_ISLAND_DIALOG_ID };

let server: FastifyInstance;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});

afterAll(async () => {
	await server.close();
});

beforeEach(async () => {
	conditions.simulateMonisl = true;
	await cleanDatabase();
});

async function addDinoz(userId: string, hasRasca = true): Promise<Player> {
	const dinoz = await createTestDinoz({ userId, placeId: PlaceEnum.PORT_DE_PRECHE });
	if (hasRasca) await dinozStatuses.addStatusToDinoz(dinoz.id, DinozStatusId.RASCAPHANDRE_DECOY);
	return { userId, dinozId: dinoz.id, dialogId: JOVEBOZE_ISLAND_DIALOG_ID };
}

async function player(quantity = 0, hasRasca = true) {
	const user = await createTestUser({ withTutorial: false });
	if (quantity) {
		await prisma.userItems.create({ data: { userId: user.id, itemId: Item.HOT_BREAD, quantity } });
	}
	return addDinoz(user.id, hasRasca);
}

function request(p: Player, now = first) {
	return selectDialogLink({ ...p, phaseId: 'begin', linkId: 'askBread', now });
}

function deliver(p: Player, now = second) {
	return selectDialogLink({ ...p, phaseId: 'askBread', linkId: 'giveBread', now });
}

function claim(p: Player) {
	return selectDialogLink({ ...p, phaseId: 'begin', linkId: 'requestAccess', now: second });
}

function snapshot(p: Player) {
	return readMonislScenarioState(prisma, p.userId);
}

async function bread(p: Player) {
	const item = await prisma.userItems.findUnique({
		where: { itemId_userId: { userId: p.userId, itemId: Item.HOT_BREAD } }
	});
	return item?.quantity ?? 0;
}

function accessCount(p: Player) {
	return prisma.dinozStatus.count({ where: { dinozId: p.dinozId, statusId: DinozStatusId.MONISL } });
}

describe('Jovébozé island access', () => {
	it.each([
		{ label: 'without individual access', hasAccess: false },
		{ label: 'with individual access on another Dinoz', hasAccess: true }
	])('rejects a v1 account $label without changing any persisted data', async ({ hasAccess }) => {
		const p = await player(1);
		const owner = await prisma.user.findUniqueOrThrow({ where: { id: p.userId } });
		const legacy = await prisma.userScenario.create({
			data: {
				userId: owner.id,
				scenarioKey: 'monisl',
				progression: 4,
				tracking: 17,
				state: {
					version: 1,
					account: { oldMarker: { source: 'legacy', value: null } },
					timers: { oldClock: ['preserve', 3] },
					mbegin: {},
					milestones: {},
					cuzco: {}
				}
			}
		});
		const carrier = hasAccess ? await addDinoz(owner.id) : undefined;
		if (carrier) await dinozStatuses.addStatusToDinoz(carrier.dinozId, DinozStatusId.MONISL);

		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const baseUrl = `/api/dialog/${p.dialogId}`;
		const headers = { cookie: createAuthCookie(server, owner) };
		const query = `?dinozId=${p.dinozId}`;
		const open = await server.inject({ method: 'POST', url: `${baseUrl}/start${query}`, headers });
		const ask = await server.inject({
			method: 'POST',
			url: `${baseUrl}/links/askBread${query}`,
			headers,
			payload: { phaseId: 'begin' }
		});
		const delivery = await server.inject({
			method: 'POST',
			url: `${baseUrl}/links/giveBread${query}`,
			headers,
			payload: { phaseId: 'askBread' }
		});
		for (const response of [open, ask, delivery]) {
			expect(response.statusCode).toBe(409);
			expect(response.json()).toMatchObject({ code: 'Monster Island account state requires review' });
		}
		const anomaly = '[monisl] Individual access without a recorded bread delivery';
		const anomalies = warning.mock.calls.filter(([message]) => message === anomaly);
		expect(anomalies).toEqual(hasAccess ? Array.from({ length: 3 }, () => [anomaly, { userId: owner.id }]) : []);
		expect(await prisma.userScenario.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(legacy);
		expect(await bread(p)).toBe(1);
		expect(await accessCount(p)).toBe(0);
		if (carrier) expect(await accessCount(carrier)).toBe(1);
	});

	it('rejects a Dinoz without rasca before creating account progress', async () => {
		const p = await player(1, false);
		await expect(startDialog(p)).rejects.toThrow('dialogNotAvailable');
		await expect(request(p)).rejects.toThrow('dialogNotAvailable');
		expect((await snapshot(p)).kind).toBe('missing');
		expect(await bread(p)).toBe(1);
	});

	it('requires the owner and the port', async () => {
		const p = await player();
		const other = await player();
		await expect(request({ ...p, userId: other.userId })).rejects.toThrow('dinozDoesNotBelongToUser');
		await prisma.dinoz.update({ where: { id: p.dinozId }, data: { placeId: PlaceEnum.DINOVILLE } });
		await expect(request(p)).rejects.toThrow('dialogNotAvailable');
		expect((await snapshot(p)).kind).toBe('missing');
	});

	it('records the search when Jovébozé asks for bread and keeps its original start on repetition', async () => {
		const p = await player();
		expect((await startDialog(p)).links.map(link => link.id)).toEqual(['askBread']);
		expect((await snapshot(p)).kind).toBe('missing');
		await expect(resumeDialogPhase({ ...p, phaseId: 'askBread' })).rejects.toThrow('dialogNotAvailable');
		expect((await request(p)).phaseId).toBe('askBread');
		const started = await snapshot(p);
		expect(started).toMatchObject({
			kind: 'v2',
			progression: 0,
			state: { account: { searchStartedAt: first.toISOString() } }
		});
		await request(p, second);
		expect(await snapshot(p)).toEqual(started);
	});

	it('does not accept a forged delivery before the bread request', async () => {
		const p = await player(1);
		await expect(deliver(p)).rejects.toThrow('must request the bread first');
		expect(await accessCount(p)).toBe(0);
		expect(await bread(p)).toBe(1);
		expect((await snapshot(p)).kind).toBe('missing');
	});

	it('keeps the search pending when inventory contains no Hot Bread', async () => {
		const p = await player();
		expect((await request(p)).links).toEqual([]);
		await expect(deliver(p)).rejects.toThrow();
		expect((await snapshot(p)).state.account).toEqual({ searchStartedAt: first.toISOString() });
		expect(await accessCount(p)).toBe(0);
	});

	it('consumes one transferable catalog item and records the first access once', async () => {
		const p = await player(2);
		await request(p);
		expect((await deliver(p)).phaseId).toBe('access');
		expect((await snapshot(p)).state.account).toEqual({
			searchStartedAt: first.toISOString(),
			hotpanConsumedAt: second.toISOString()
		});
		await deliver(p, new Date(second.getTime() + 3_000));
		expect(await bread(p)).toBe(1);
		expect(await accessCount(p)).toBe(1);
		expect((await snapshot(p)).state.account).toHaveProperty('hotpanConsumedAt', second.toISOString());
	});

	it('grants a second eligible Dinoz access without charging another bread', async () => {
		const p = await player(1);
		await request(p);
		await deliver(p);
		const other = await addDinoz(p.userId);
		expect((await startDialog(other)).links.map(link => link.id)).toEqual(['requestAccess']);
		await claim(other);
		await claim(other);
		expect(await accessCount(other)).toBe(1);
		expect(await bread(p)).toBe(0);
	});

	it('rejects a second Dinoz without rasca even when the account paid', async () => {
		const p = await player(1);
		await request(p);
		await deliver(p);
		const other = await addDinoz(p.userId, false);
		await expect(claim(other)).rejects.toThrow('dialogNotAvailable');
		expect(await accessCount(other)).toBe(0);
	});

	it('serializes concurrent deliveries from different Dinoz of the same account', async () => {
		const p = await player(2);
		const other = await addDinoz(p.userId);
		await Promise.all([request(p), request(other, second)]);
		const results = await Promise.all([deliver(p), deliver(other)]);
		expect(results.map(result => result.phaseId)).toEqual(['access', 'access']);
		expect(await bread(p)).toBe(1);
		expect(await accessCount(p)).toBe(1);
		expect(await accessCount(other)).toBe(1);
	});

	it('rolls back both bread and account unlock when the individual status write fails', async () => {
		const p = await player(1);
		await request(p);
		vi.spyOn(dinozStatuses, 'addStatusToDinoz').mockImplementationOnce(async (_id, _status, tx) => {
			if (!tx || !('userItems' in tx)) throw new Error('Missing transaction client');
			expect(tx).not.toBe(prisma);
			const transaction = tx as Prisma.TransactionClient;
			expect((await readMonislScenarioState(transaction, p.userId)).state.account).toHaveProperty('hotpanConsumedAt');
			expect(await transaction.userItems.count({ where: { userId: p.userId, itemId: Item.HOT_BREAD } })).toBe(0);
			throw new Error('status write failed');
		});
		await expect(deliver(p)).rejects.toThrow('status write failed');
		expect(await bread(p)).toBe(1);
		expect((await snapshot(p)).state.account).toEqual({ searchStartedAt: first.toISOString() });
		expect(await accessCount(p)).toBe(0);
	});

	it('preserves individual access through a market sale and charges the buyer once for their own account unlock', async () => {
		const source = await player(1);
		await request(source);
		await deliver(source);
		expect(await accessCount(source)).toBe(1);
		const sourceKey = { scenarioKey_userId: { scenarioKey: 'monisl', userId: source.userId } };
		const sourceBefore = await prisma.userScenario.findUniqueOrThrow({ where: sourceKey });
		expect((await snapshot(source)).state.account).toHaveProperty('hotpanConsumedAt', second.toISOString());

		const destination = await player(2);
		expect((await snapshot(destination)).kind).toBe('missing');
		const seller = await prisma.user.findUniqueOrThrow({ where: { id: source.userId } });
		const buyer = await prisma.user.findUniqueOrThrow({ where: { id: destination.userId } });
		await prisma.dinoz.update({
			where: { id: source.dinozId },
			data: { placeId: PlaceEnum.PLACE_DU_MARCHE, canRename: false }
		});
		await createTestDinoz({ userId: buyer.id, placeId: PlaceEnum.PLACE_DU_MARCHE, canRename: false });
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

		const published = await server.inject({
			method: 'PUT',
			url: '/api/market/',
			headers: { cookie: createAuthCookie(server, seller) },
			payload: { dinozId: source.dinozId, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		const offer = published.json<{ id: number; code?: string }>();
		expect(published.statusCode, `publication: ${offer.code ?? ''}`).toBe(200);

		const buyerHeaders = { cookie: createAuthCookie(server, buyer) };
		const bid = await server.inject({
			method: 'POST',
			url: `/api/market/${offer.id}/bid`,
			headers: buyerHeaders,
			payload: { value: Math.ceil(MARKET_MIN_VALUE / 1_000) }
		});
		expect(bid.statusCode, `bid: ${bid.json<{ code?: string }>().code ?? ''}`).toBe(200);
		// Move only the expiry time; the production service settles the expiry.
		await prisma.offer.update({ where: { id: offer.id }, data: { endDate: new Date(Date.now() - 1_000) } });
		expect(await expireMarketOffer(offer.id)).toBe(true);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.ENDED
		});

		const acquired = await server.inject({
			method: 'POST',
			url: `/api/market/${offer.id}/claim`,
			headers: buyerHeaders
		});
		expect(acquired.statusCode, `claim: ${acquired.json<{ code?: string }>().code ?? ''}`).toBe(200);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offer.id } })).toMatchObject({
			status: OfferStatus.CLAIMED
		});
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: source.dinozId } })).toMatchObject({
			userId: buyer.id
		});
		expect(await accessCount(source)).toBe(1);
		expect((await snapshot(destination)).kind).toBe('missing');

		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect((await startDialog(destination)).links.map(link => link.id)).toEqual(['askBread']);
		expect(warning).toHaveBeenCalledWith('[monisl] Individual access without a recorded bread delivery', {
			userId: buyer.id
		});
		await expect(claim(destination)).rejects.toThrow();
		expect(await accessCount(destination)).toBe(0);
		expect(await bread(destination)).toBe(2);

		const buyerAskedAt = new Date(second.getTime() + 3_000);
		const buyerPaidAt = new Date(second.getTime() + 6_000);
		await request(destination, buyerAskedAt);
		expect((await snapshot(destination)).state.account).toEqual({ searchStartedAt: buyerAskedAt.toISOString() });
		expect(await accessCount(destination)).toBe(0);
		expect(await bread(destination)).toBe(2);
		await deliver(destination, buyerPaidAt);
		expect((await snapshot(destination)).state.account).toEqual({
			searchStartedAt: buyerAskedAt.toISOString(),
			hotpanConsumedAt: buyerPaidAt.toISOString()
		});
		expect(await accessCount(destination)).toBe(1);
		expect(await bread(destination)).toBe(1);

		warning.mockClear();
		const later = await addDinoz(buyer.id);
		expect((await startDialog(later)).links.map(link => link.id)).toEqual(['requestAccess']);
		await claim(later);
		expect(warning).not.toHaveBeenCalled();
		expect(await accessCount(later)).toBe(1);
		expect(await bread(destination)).toBe(1);
		expect(await prisma.userScenario.findUniqueOrThrow({ where: sourceKey })).toEqual(sourceBefore);
	});

	it('keeps inventory, unlocks and requests isolated across accounts', async () => {
		const paid = await player(1);
		const unpaid = await player(1);
		await Promise.all([request(paid), request(unpaid)]);
		await deliver(paid);
		expect((await snapshot(unpaid)).state.account).toEqual({ searchStartedAt: first.toISOString() });
		expect(await bread(unpaid)).toBe(1);
		await expect(claim(unpaid)).rejects.toThrow();
		expect(await accessCount(unpaid)).toBe(0);
	});

	it('keeps the dialogue and the ferry disabled with the real global configuration', async () => {
		conditions.simulateMonisl = false;
		expect(gameConfig.world.activeFeatures).not.toContain('monisl');
		const p = await player(1);
		await dinozStatuses.addStatusToDinoz(p.dinozId, DinozStatusId.MONISL);
		expect((await listAvailableDialogs(p)).map(dialog => dialog.id)).not.toContain(p.dialogId);
		await expect(startDialog(p)).rejects.toThrow('dialogNotAvailable');
		await expect(request(p)).rejects.toThrow('dialogNotAvailable');
		await expect(deliver(p)).rejects.toThrow('dialogNotAvailable');
		const user = await getDinozFightDataRequest(p.dinozId, p.userId);
		const ferry = placeListv2[PlaceEnum.PORT_DE_PRECHE].moves.find(
			move => move.target === PlaceEnum.GO_TO_MONSTER_ISLAND
		);
		expect(canGoToThisPlace(user!, ferry!.condition!, p.dinozId)).toBe(false);
		expect((await snapshot(p)).kind).toBe('missing');
		expect(await bread(p)).toBe(1);
	});
});
