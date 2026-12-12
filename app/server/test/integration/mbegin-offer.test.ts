import { JOVEBOZE_ISLAND_DIALOG_ID } from '@dinorpg/core/models/dialogs/data/joveboze.dialog.js';
import { MBEGIN_OFFER_DIALOG_ID as OFFER } from '@dinorpg/core/models/dialogs/data/mbeginOffer.dialog.js';
import { MONISL_FRUTOX_GUARD, MONISL_VEGETOX_GUARD } from '@dinorpg/core/models/dialogs/data/monislGuards.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DinozState, OfferStatus, type Prisma } from '../../../prisma/index.js';
import { selectDialogLink, startDialog } from '../../src/Dialog/Service/dialog.service.js';
import { addStatusToDinoz } from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import * as scenarioState from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const testFlags = vi.hoisted(() => ({ island: true }));

vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: actual } = await original();
	return {
		default: {
			...actual,
			world: {
				...actual.world,
				get activeFeatures() {
					return testFlags.island ? [...actual.world.activeFeatures, 'monisl'] : actual.world.activeFeatures;
				}
			}
		}
	};
});

type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; dinozId: number };
let server: FastifyInstance;
const stamp = new Date('2026-06-01T12:00:00.000Z');
const paidAt = stamp.toISOString();
const account = { searchStartedAt: paidAt, hotpanConsumedAt: paidAt, mgard1: true, mgard2: true };
const monisl = {
	...scenarioState.initialMonislScenarioState,
	account,
	timers: { mayincaStartedAt: paidAt }
} satisfies Prisma.InputJsonObject;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	testFlags.island = true;
	await cleanDatabase();
});
afterAll(async () => server.close());

function row(actor: Actor, scenarioKey = 'mbegin') {
	return prisma.userScenario.findUnique({
		where: { scenarioKey_userId: { userId: actor.user.id, scenarioKey } }
	});
}

async function dino(user: User, placeId = PlaceEnum.PORT_MONSTRUEUX, access = true): Promise<Actor> {
	const { id } = await createTestDinoz({ userId: user.id, placeId, canRename: false });
	if (access) await addStatusToDinoz(id, DinozStatusId.MONISL);
	return { user, dinozId: id };
}

async function fixture(state: Prisma.InputJsonObject | null = monisl): Promise<Actor> {
	const user = await createTestUser({ withTutorial: false });
	if (state) {
		await prisma.userScenario.create({
			data: { userId: user.id, scenarioKey: 'monisl', state, updatedAt: stamp }
		});
	}
	return dino(user);
}

function auth(user: User) {
	return { cookie: createAuthCookie(server, user) };
}

function list(actor: Actor) {
	return server.inject({ method: 'GET', url: `/api/dialog/?dinozId=${actor.dinozId}`, headers: auth(actor.user) });
}

function open(actor: Actor, dialogId = OFFER) {
	return server.inject({
		method: 'POST',
		url: `/api/dialog/${dialogId}/start?dinozId=${actor.dinozId}`,
		headers: auth(actor.user)
	});
}

function choose(actor: Actor, phaseId: string, linkId: string, sequenceProof?: string, dialogId = OFFER) {
	return server.inject({
		method: 'POST',
		url: `/api/dialog/${dialogId}/links/${linkId}?dinozId=${actor.dinozId}`,
		headers: auth(actor.user),
		payload: { phaseId, sequenceProof }
	});
}

function phase(response: { statusCode: number; body: string; json: <T>() => T }, id: string) {
	expect(response.statusCode, response.body).toBe(200);
	const result = response.json<DialogPhaseResponse>();
	expect(result.phaseId).toBe(id);
	expect(result.actions).toEqual({});
	return result;
}

async function offer(actor: Actor) {
	let current = phase(await open(actor), 'begin');
	for (const id of ['listen', 'yes', 'mission']) {
		expect(current.links.map(link => link.id)).toEqual([id]);
		current = phase(await choose(actor, current.phaseId, id, current.links[0].sequenceProof), id);
	}
	expect(current.links.map(link => link.id)).toEqual(['accept']);
	return current.links[0].sequenceProof;
}

function accept(actor: Actor, proof?: string) {
	return choose(actor, 'mission', 'accept', proof);
}

describe('Hombre raro account mission offer', () => {
	it('offers Filou and leaves the account untouched until explicit acceptance at stage 1', async () => {
		const actor = await fixture();
		const inventory = await prisma.userItems.create({
			data: { userId: actor.user.id, itemId: Item.HOT_BREAD, quantity: 2 }
		});
		const before = await row(actor, 'monisl');
		const visible = await list(actor);
		expect(visible.statusCode, visible.body).toBe(200);
		expect(visible.json()).toContainEqual(
			expect.objectContaining({
				id: OFFER,
				pnj: expect.objectContaining({ gfx: 'filou', image: true })
			})
		);
		await offer(actor);
		expect(await row(actor)).toBeNull();
		expect(await row(actor, 'monisl')).toEqual(before);
		const accepted = phase(await accept(actor, await offer(actor)), 'accepted');
		expect(accepted.text).toBe('npc.mbeginOffer.accepted');
		expect(accepted.links).toEqual([]);
		expect(accepted).not.toHaveProperty('state');
		expect(await row(actor)).toMatchObject({ progression: 1, tracking: 0 });
		const after = await row(actor, 'monisl');
		expect(after).toMatchObject({
			...before,
			state: { ...monisl, mbegin: { startedAt: expect.any(String) } }
		});
		expect(await prisma.userItems.findMany({ where: { userId: actor.user.id } })).toEqual([inventory]);
		expect(await prisma.dinozMissions.count({ where: { dinozId: actor.dinozId } })).toBe(0);
	});

	it.each([
		'disabled',
		'missing access',
		'wrong location',
		'dead',
		'unavailable',
		'selling',
		'concentrating',
		'unpaid',
		'missing mgard1',
		'missing mgard2',
		'v1',
		'absent account'
	] as const)('blocks list, opening, offer and acceptance when %s', async reason => {
		let data: Prisma.InputJsonObject | null = monisl;
		if (reason === 'unpaid') data = { ...monisl, account: { mgard1: true, mgard2: true } };
		if (reason === 'missing mgard1') data = { ...monisl, account: { ...account, mgard1: false } };
		if (reason === 'missing mgard2') data = { ...monisl, account: { ...account, mgard2: false } };
		if (reason === 'absent account') data = null;
		if (reason === 'v1') data = { version: 1, account, timers: {}, mbegin: {}, milestones: {}, cuzco: {} };
		const actor = await fixture(data);
		const id = actor.dinozId;
		switch (reason) {
			case 'disabled':
				testFlags.island = false;
				break;
			case 'missing access':
				await prisma.dinozStatus.deleteMany({ where: { dinozId: id } });
				break;
			case 'wrong location':
				await prisma.dinoz.update({ where: { id }, data: { placeId: PlaceEnum.DINOVILLE } });
				break;
			case 'dead':
				await prisma.dinoz.update({ where: { id }, data: { life: 0 } });
				break;
			case 'unavailable':
				await prisma.dinoz.update({ where: { id }, data: { state: DinozState.frozen } });
				break;
			case 'selling':
				await prisma.dinoz.update({ where: { id }, data: { state: DinozState.selling } });
				break;
			case 'concentrating':
				await prisma.dinozConcentration.create({
					data: { dinoz: { connect: { id } }, session: { create: { scopeKey: 'j61' } } }
				});
				break;
		}
		const prior = await row(actor, 'monisl');
		const visible = await list(actor);
		expect(visible.statusCode, visible.body).toBe(200);
		expect(visible.json<Array<{ id: string }>>().map(entry => entry.id)).not.toContain(OFFER);
		expect((await open(actor)).statusCode).toBe(400);
		expect((await choose(actor, 'yes', 'mission')).statusCode).toBe(400);
		expect((await accept(actor)).statusCode).toBe(400);
		expect(await row(actor)).toBeNull();
		expect(await row(actor, 'monisl')).toEqual(prior);
	});

	it('requires the complete offer proof and protects it against another account, Dinoz, phase or link', async () => {
		const actor = await fixture();
		const sibling = await dino(actor.user);
		const outsider = await fixture();
		const foreign = { user: outsider.user, dinozId: actor.dinozId };
		expect((await list(foreign)).statusCode).toBe(400);
		expect((await open(foreign)).statusCode).toBe(400);
		const begin = phase(await open(actor), 'begin');
		const proof = await offer(actor);
		expect((await choose(actor, 'yes', 'mission', begin.links[0].sequenceProof)).statusCode).toBe(400);
		expect((await accept(actor)).statusCode).toBe(400);
		expect((await accept(actor, begin.links[0].sequenceProof)).statusCode).toBe(400);
		expect((await accept(sibling, proof)).statusCode).toBe(400);
		expect((await accept(outsider, proof)).statusCode).toBe(400);
		expect((await accept(foreign, proof)).statusCode).toBe(400);
		expect((await choose(actor, 'mission', 'instructions', proof)).statusCode).toBe(400);
		const resumed = await server.inject({
			method: 'POST',
			url: `/api/dialog/${OFFER}/resume?dinozId=${actor.dinozId}`,
			headers: auth(actor.user),
			payload: { phaseId: 'mission' }
		});
		expect(resumed.statusCode).toBe(400);
		expect(await row(actor)).toBeNull();
		expect(await row(outsider)).toBeNull();
	});

	it('accepts a cursed Dinoz and rechecks eligibility after the offer', async () => {
		const actor = await fixture();
		await addStatusToDinoz(actor.dinozId, DinozStatusId.CUSCOUZ_MALEDICTION);
		const proof = await offer(actor);
		await prisma.dinoz.update({ where: { id: actor.dinozId }, data: { state: DinozState.selling } });
		expect((await accept(actor, proof)).statusCode).toBe(400);
		expect(await row(actor)).toBeNull();
		await prisma.dinoz.update({ where: { id: actor.dinozId }, data: { state: null } });
		phase(await accept(actor, proof), 'accepted');
		expect(await row(actor)).toMatchObject({ progression: 1 });
	});

	it('expires a proof at the deadline and can restart the offer', async () => {
		const actor = await fixture();
		const params = { userId: actor.user.id, dinozId: actor.dinozId, dialogId: OFFER };
		const begin = await startDialog({ ...params, now: stamp });
		await expect(
			selectDialogLink({
				...params,
				phaseId: 'begin',
				linkId: 'listen',
				sequenceProof: begin.links[0].sequenceProof,
				now: new Date(stamp.getTime() + 15 * 60_000)
			})
		).rejects.toThrow('dialogNotAvailable');
		phase(await accept(actor, await offer(actor)), 'accepted');
	});

	it.each([false, true])('serializes duplicate acceptance (different Dinoz: %s)', async different => {
		const actor = await fixture();
		const other = different ? await dino(actor.user) : actor;
		const proof = await offer(actor);
		const otherProof = await offer(other);
		const results = await Promise.all([accept(actor, proof), accept(other, otherProof)]);
		expect(results.map(result => result.statusCode).sort()).toEqual([200, 400]);
		expect(await prisma.userScenario.count({ where: { userId: actor.user.id, scenarioKey: 'mbegin' } })).toBe(1);
		const before = await row(actor, 'monisl');
		expect(before?.state).toMatchObject({ mbegin: { startedAt: expect.any(String) } });
		expect((await accept(actor, proof)).statusCode).toBe(400);
		expect(await row(actor, 'monisl')).toEqual(before);
		expect((await list(other)).json<Array<{ id: string }>>().map(entry => entry.id)).not.toContain(OFFER);
		expect((await open(other)).statusCode).toBe(400);
	});

	it('does not offer a completed mission again', async () => {
		const actor = await fixture({
			...monisl,
			mbegin: {
				startedAt: paidAt,
				waitTwoHoursStartedAt: paidAt,
				waitOneHourStartedAt: '2026-06-01T15:00:00Z',
				completedAt: '2026-06-01T17:00:00Z',
				xpRecipientDinozId: 1,
				xpAwardedAt: '2026-06-01T17:00:00Z'
			}
		});
		const previous = await prisma.userScenario.create({
			data: { userId: actor.user.id, scenarioKey: 'mbegin', progression: 13 }
		});
		expect((await list(actor)).json<Array<{ id: string }>>().map(entry => entry.id)).not.toContain(OFFER);
		expect((await open(actor)).statusCode).toBe(400);
		expect(await row(actor)).toEqual(previous);
	});

	it('rolls back a newly created stage if saving the shared start metadata fails', async () => {
		const actor = await fixture();
		const proof = await offer(actor);
		const before = await row(actor, 'monisl');
		const patch = vi.spyOn(scenarioState, 'patchMonislScenarioStateTx').mockImplementationOnce(async tx => {
			expect(
				await tx.userScenario.findUniqueOrThrow({
					where: { scenarioKey_userId: { scenarioKey: 'mbegin', userId: actor.user.id } }
				})
			).toMatchObject({ progression: 1 });
			throw new Error('j61 injected metadata failure');
		});
		expect((await accept(actor, proof)).statusCode).toBe(500);
		expect(patch).toHaveBeenCalledOnce();
		expect(await row(actor)).toBeNull();
		expect(await row(actor, 'monisl')).toEqual(before);
		phase(await accept(actor, proof), 'accepted');
	});

	it('preserves seller progress through a real market transfer and requires buyer prerequisites', async () => {
		const seller = await fixture();
		phase(await accept(seller, await offer(seller)), 'accepted');
		const sellerMbegin = await row(seller);
		const sellerMonisl = await row(seller, 'monisl');
		const buyer = await fixture(null);
		await prisma.dinoz.update({ where: { id: seller.dinozId }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
		await dino(buyer.user, PlaceEnum.PLACE_DU_MARCHE, false);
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
			headers: auth(seller.user),
			payload: { dinozId: seller.dinozId, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		expect(published.statusCode, published.body).toBe(200);
		const offerId = published.json<{ id: number }>().id;
		const bid = await server.inject({
			method: 'POST',
			url: `/api/market/${offerId}/bid`,
			headers: auth(buyer.user),
			payload: { value: Math.ceil(MARKET_MIN_VALUE / 1_000) }
		});
		expect(bid.statusCode, bid.body).toBe(200);
		await prisma.offer.update({ where: { id: offerId }, data: { endDate: new Date(Date.now() - 1_000) } });
		expect(await expireMarketOffer(offerId)).toBe(true);
		const claim = await server.inject({
			method: 'POST',
			url: `/api/market/${offerId}/claim`,
			headers: auth(buyer.user)
		});
		expect(claim.statusCode, claim.body).toBe(200);
		expect(await prisma.offer.findUniqueOrThrow({ where: { id: offerId } })).toMatchObject({
			status: OfferStatus.CLAIMED
		});
		expect(
			await prisma.dinoz.findUniqueOrThrow({ where: { id: seller.dinozId }, include: { status: true } })
		).toMatchObject({
			userId: buyer.user.id,
			status: expect.arrayContaining([expect.objectContaining({ statusId: DinozStatusId.MONISL })])
		});

		const transferred = { user: buyer.user, dinozId: seller.dinozId };
		await prisma.dinoz.update({ where: { id: transferred.dinozId }, data: { placeId: PlaceEnum.PORT_MONSTRUEUX } });
		expect(await row(buyer)).toBeNull();
		expect(await row(buyer, 'monisl')).toBeNull();
		expect((await open(transferred)).statusCode).toBe(400);

		const preparer = await dino(buyer.user, PlaceEnum.PORT_DE_PRECHE, false);
		await addStatusToDinoz(preparer.dinozId, DinozStatusId.RASCAPHANDRE_DECOY);
		await prisma.userItems.create({ data: { userId: buyer.user.id, itemId: Item.HOT_BREAD, quantity: 1 } });
		phase(await choose(preparer, 'begin', 'askBread', undefined, JOVEBOZE_ISLAND_DIALOG_ID), 'askBread');
		phase(await choose(preparer, 'askBread', 'giveBread', undefined, JOVEBOZE_ISLAND_DIALOG_ID), 'access');
		expect((await open(transferred)).statusCode).toBe(400);
		phase(await choose(transferred, 'begin', 'why', undefined, MONISL_FRUTOX_GUARD), 'why');
		const begin = phase(await open(transferred, MONISL_VEGETOX_GUARD), 'begin');
		const where = phase(
			await choose(transferred, 'begin', 'where', begin.links[0].sequenceProof, MONISL_VEGETOX_GUARD),
			'where'
		);
		phase(await choose(transferred, 'where', 'ok', where.links[0].sequenceProof, MONISL_VEGETOX_GUARD), 'ok');
		phase(await accept(transferred, await offer(transferred)), 'accepted');
		expect(await row(buyer)).toMatchObject({ progression: 1 });
		expect(await row(seller)).toEqual(sellerMbegin);
		expect(await row(seller, 'monisl')).toEqual(sellerMonisl);
	});
});
