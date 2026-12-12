import { JOVEBOZE_ISLAND_DIALOG_ID } from '@dinorpg/core/models/dialogs/data/joveboze.dialog.js';
import {
	MONISL_FRUTOX_GUARD as FRUTOX,
	MONISL_VEGETOX_GUARD as VEGETOX
} from '@dinorpg/core/models/dialogs/data/monislGuards.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DinozState, OfferStatus, type Prisma } from '../../../prisma/index.js';
import gameConfig from '../../src/config/game.config.js';
import { selectDialogLink, startDialog } from '../../src/Dialog/Service/dialog.service.js';
import { addStatusToDinoz } from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { prisma } from '../../src/prisma.js';
import * as scenarios from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const flags = vi.hoisted(() => ({ island: true }));

vi.mock(import('../../src/utils/conditions/checkDialogCondition.js'), async original => {
	const actual = await original();
	return {
		...actual,
		checkDialogCondition: (...[condition, context]: Parameters<typeof actual.checkDialogCondition>) =>
			actual.checkDialogCondition(
				condition,
				flags.island
					? {
							...context,
							world: { ...context.world, activeFeatures: new Set([...context.world.activeFeatures, 'monisl']) }
						}
					: context
			)
	};
});

vi.mock(import('../../src/utils/conditions/buildConditionContext.js'), async original => {
	const actual = await original();
	return {
		...actual,
		buildConditionContext: (...[user, dinozId, maps, options]: Parameters<typeof actual.buildConditionContext>) =>
			actual.buildConditionContext(
				user,
				dinozId,
				maps,
				flags.island ? { ...options, activeFeatures: [...(options?.activeFeatures ?? []), 'monisl'] } : options
			)
	};
});

// The ferry regression exercises real movement gates and placement with a deterministic encounter result.
vi.mock(import('../../src/Fight/Service/fight.service.js'), async original => {
	const actual = await original();
	return {
		...actual,
		fightMonstersAtPlace: vi.fn<typeof actual.fightMonstersAtPlace>(async (team, place, user, options) =>
			place === PlaceEnum.PORT_MONSTRUEUX
				? {
						fighters: [],
						goldEarned: 0,
						xpEarned: 0,
						levelUp: false,
						totalHpLost: 0,
						result: true,
						history: [],
						hpLost: [],
						itemsUsed: [],
						itemWon: undefined,
						itemWonQuantity: 0,
						monsterHuntLoot: undefined,
						monsterHuntRewards: undefined,
						autoReequipped: [],
						missingReequip: [],
						place
					}
				: actual.fightMonstersAtPlace(team, place, user, options)
		)
	};
});

type User = Awaited<ReturnType<typeof createTestUser>>;
type Guard = typeof FRUTOX | typeof VEGETOX;
let server: FastifyInstance;

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	flags.island = true;
	await cleanDatabase();
});
afterAll(async () => server.close());

const paidAt = '2026-06-01T12:00:00.000Z';
const storedAt = new Date('2026-06-02T12:00:00.000Z');
const state = {
	version: 2,
	account: { searchStartedAt: paidAt, hotpanConsumedAt: paidAt },
	timers: { mayincaStartedAt: paidAt },
	mbegin: {},
	milestones: {},
	cuzco: {},
	operations: []
} satisfies Prisma.InputJsonObject;

function row(user: User) {
	return prisma.userScenario.findUnique({
		where: { scenarioKey_userId: { userId: user.id, scenarioKey: 'monisl' } }
	});
}

function paid(user: User) {
	return prisma.userScenario.create({
		data: { userId: user.id, scenarioKey: 'monisl', progression: 4, tracking: 7, state, updatedAt: storedAt }
	});
}

async function dino(user: User, placeId = PlaceEnum.PORT_MONSTRUEUX, access = true) {
	const { id } = await createTestDinoz({ userId: user.id, placeId, canRename: false });
	if (access) await addStatusToDinoz(id, DinozStatusId.MONISL);
	return id;
}

async function fixture(hasPaid = true) {
	const user = await createTestUser({ withTutorial: false });
	if (hasPaid) await paid(user);
	return { user, dinozId: await dino(user) };
}

function auth(user: User) {
	return { cookie: createAuthCookie(server, user) };
}

function open(user: User, dinozId: number, guard: Guard) {
	return server.inject({ method: 'POST', url: `/api/dialog/${guard}/start?dinozId=${dinozId}`, headers: auth(user) });
}

function choose(user: User, dinozId: number, guard: Guard, phaseId: string, linkId: string, sequenceProof?: string) {
	return server.inject({
		method: 'POST',
		url: `/api/dialog/${guard}/links/${linkId}?dinozId=${dinozId}`,
		headers: auth(user),
		payload: { phaseId, sequenceProof }
	});
}

function expectPhase(response: { statusCode: number; json: <T>() => T }, phaseId: string) {
	expect(response.statusCode, JSON.stringify(response.json())).toBe(200);
	const phase = response.json<DialogPhaseResponse>();
	expect(phase.phaseId).toBe(phaseId);
	expect(phase.actions).toEqual({});
	return phase;
}

async function whereProof(user: User, dinozId: number) {
	const begin = expectPhase(await open(user, dinozId, VEGETOX), 'begin');
	const where = expectPhase(
		await choose(user, dinozId, VEGETOX, 'begin', 'where', begin.links[0].sequenceProof),
		'where'
	);
	return where.links[0].sequenceProof;
}

async function finish(user: User, dinozId: number, guard: Guard) {
	if (guard === FRUTOX) {
		expectPhase(await choose(user, dinozId, guard, 'begin', 'why'), 'why');
	} else {
		expectPhase(await choose(user, dinozId, guard, 'where', 'ok', await whereProof(user, dinozId)), 'ok');
	}
}

async function list(user: User, dinozId: number) {
	return server.inject({ method: 'GET', url: `/api/dialog/?dinozId=${dinozId}`, headers: auth(user) });
}

describe('Monster Island port guards', () => {
	it.each([
		[FRUTOX, VEGETOX],
		[VEGETOX, FRUTOX]
	] as const)(
		'grants only the respective flags in order %s then %s and preserves all previous progress',
		async (first, second) => {
			const { user, dinozId } = await fixture();
			const other = await dino(user);
			const inventory = await prisma.userItems.create({
				data: { userId: user.id, itemId: Item.HOT_BREAD, quantity: 2 }
			});
			const before = await row(user);
			const available = await list(user, dinozId);
			expect(available.statusCode).toBe(200);
			expect(available.json()).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ id: FRUTOX, pnj: expect.objectContaining({ gfx: 'frutguard', image: true }) }),
					expect.objectContaining({ id: VEGETOX, pnj: expect.objectContaining({ gfx: 'vegeguard', image: true }) })
				])
			);
			expect(await row(user)).toEqual(before);
			await finish(user, dinozId, first);
			const flag = first === FRUTOX ? 'mgard1' : 'mgard2';
			expect(await row(user)).toEqual({ ...before, state: { ...state, account: { ...state.account, [flag]: true } } });
			await finish(user, other, second);
			const expected = { ...before, state: { ...state, account: { ...state.account, mgard1: true, mgard2: true } } };
			expect(await row(user)).toEqual(expected);
			const patch = vi.spyOn(scenarios, 'patchMonislScenarioStateTx');
			await finish(user, dinozId, first);
			expect(patch).not.toHaveBeenCalled();
			expect(await row(user)).toEqual(expected);
			expect(await prisma.userItems.findMany({ where: { userId: user.id } })).toEqual([inventory]);
			expect(await prisma.userScenario.count({ where: { userId: user.id, scenarioKey: 'mbegin' } })).toBe(0);
			expect(await prisma.dinozMissions.count({ where: { dinozId: { in: [dinozId, other] } } })).toBe(0);
		}
	);

	it.each([
		'disabled',
		'wrong place',
		'dead',
		'unavailable',
		'concentrating',
		'no individual access',
		'cursed',
		'unpaid',
		'v1'
	])('consistently blocks both guards when %s', async reason => {
		const { user, dinozId } = await fixture(reason !== 'unpaid' && reason !== 'v1');
		switch (reason) {
			case 'disabled':
				flags.island = false;
				expect(gameConfig.world.activeFeatures).not.toContain('monisl');
				break;
			case 'wrong place':
				await prisma.dinoz.update({ where: { id: dinozId }, data: { placeId: PlaceEnum.PORT_DE_PRECHE } });
				break;
			case 'dead':
				await prisma.dinoz.update({ where: { id: dinozId }, data: { life: 0 } });
				break;
			case 'unavailable':
				await prisma.dinoz.update({ where: { id: dinozId }, data: { state: DinozState.frozen } });
				break;
			case 'concentrating':
				await prisma.dinozConcentration.create({
					data: { dinoz: { connect: { id: dinozId } }, session: { create: { scopeKey: 'j5' } } }
				});
				break;
			case 'no individual access':
				await prisma.dinozStatus.deleteMany({ where: { dinozId, statusId: DinozStatusId.MONISL } });
				break;
			case 'cursed':
				await addStatusToDinoz(dinozId, DinozStatusId.CUSCOUZ_MALEDICTION);
				break;
			case 'v1':
				await prisma.userScenario.create({
					data: {
						userId: user.id,
						scenarioKey: 'monisl',
						state: {
							version: 1,
							account: { hotpanConsumedAt: paidAt },
							timers: {},
							mbegin: {},
							milestones: {},
							cuzco: {}
						}
					}
				});
				break;
		}
		const before = await row(user);
		const available = await list(user, dinozId);
		expect(available.statusCode).toBe(200);
		expect(available.json<Array<{ id: string }>>().map(entry => entry.id)).not.toContain(FRUTOX);
		expect(available.json<Array<{ id: string }>>().map(entry => entry.id)).not.toContain(VEGETOX);
		expect((await open(user, dinozId, FRUTOX)).statusCode).toBe(400);
		expect((await open(user, dinozId, VEGETOX)).statusCode).toBe(400);
		expect((await choose(user, dinozId, FRUTOX, 'begin', 'why')).statusCode).toBe(400);
		expect((await choose(user, dinozId, VEGETOX, 'where', 'ok')).statusCode).toBe(400);
		expect(await row(user)).toEqual(before);
	});

	it('rejects an otherwise eligible Dinoz belonging to another account and a forged indicator link', async () => {
		const { user, dinozId } = await fixture();
		const other = await fixture();
		for (const request of [
			list(other.user, dinozId),
			open(other.user, dinozId, FRUTOX),
			choose(other.user, dinozId, FRUTOX, 'begin', 'why')
		]) {
			expect((await request).statusCode).toBe(400);
		}
		expect((await choose(user, dinozId, FRUTOX, 'begin', 'mgard2')).statusCode).toBe(400);
		expect((await choose(user, dinozId, VEGETOX, 'ok', 'where')).statusCode).toBe(400);
		expect((await row(user))?.state).toEqual(state);
	});

	it('requires both Végétox steps and keeps proofs scoped to their account, Dinoz and link', async () => {
		const { user, dinozId } = await fixture();
		const sibling = await dino(user);
		const other = await fixture();
		expect((await choose(user, dinozId, VEGETOX, 'where', 'ok')).statusCode).toBe(400);
		expect((await choose(user, dinozId, VEGETOX, 'begin', 'where')).statusCode).toBe(400);
		const begin = expectPhase(await open(user, dinozId, VEGETOX), 'begin');
		expect((await choose(user, dinozId, VEGETOX, 'where', 'ok', begin.links[0].sequenceProof)).statusCode).toBe(400);
		const proof = await whereProof(user, dinozId);
		expect((await choose(user, sibling, VEGETOX, 'where', 'ok', proof)).statusCode).toBe(400);
		expect((await choose(other.user, other.dinozId, VEGETOX, 'where', 'ok', proof)).statusCode).toBe(400);
		expect((await row(user))?.state).toEqual(state);

		const resume = await server.inject({
			method: 'POST',
			url: `/api/dialog/${VEGETOX}/resume?dinozId=${dinozId}`,
			headers: auth(user),
			payload: { phaseId: 'where' }
		});
		expect(resume.statusCode).toBe(400);
		expectPhase(await open(user, dinozId, VEGETOX), 'begin');
		await addStatusToDinoz(dinozId, DinozStatusId.CUSCOUZ_MALEDICTION);
		expect((await choose(user, dinozId, VEGETOX, 'where', 'ok', proof)).statusCode).toBe(400);
		await prisma.dinozStatus.deleteMany({ where: { dinozId, statusId: DinozStatusId.CUSCOUZ_MALEDICTION } });
		expectPhase(await choose(user, dinozId, VEGETOX, 'where', 'ok', proof), 'ok');
		const patch = vi.spyOn(scenarios, 'patchMonislScenarioStateTx');
		expectPhase(await choose(user, dinozId, VEGETOX, 'where', 'ok', proof), 'ok');
		expect(patch).not.toHaveBeenCalled();
	});

	it('rejects an expired proof and allows restarting the conversation', async () => {
		const { user, dinozId } = await fixture();
		const params = { userId: user.id, dinozId, dialogId: VEGETOX };
		const begin = await startDialog({ ...params, now: storedAt });
		await expect(
			selectDialogLink({
				...params,
				phaseId: 'begin',
				linkId: 'where',
				sequenceProof: begin.links[0].sequenceProof,
				now: new Date(storedAt.getTime() + 15 * 60_000)
			})
		).rejects.toThrow('dialogNotAvailable');
		await finish(user, dinozId, VEGETOX);
	});

	it('serializes concurrent writes for the same guard and preserves both flags for different guards', async () => {
		const { user, dinozId } = await fixture();
		const other = await dino(user);
		const patch = vi.spyOn(scenarios, 'patchMonislScenarioStateTx');
		const proof = await whereProof(user, other);
		const before = await row(user);
		await Promise.all([
			finish(user, dinozId, FRUTOX),
			finish(user, other, FRUTOX),
			choose(user, other, VEGETOX, 'where', 'ok', proof).then(response => expectPhase(response, 'ok'))
		]);
		expect(patch).toHaveBeenCalledTimes(2);
		expect(await row(user)).toEqual({
			...before,
			state: { ...state, account: { ...state.account, mgard1: true, mgard2: true } }
		});
	});

	it('keeps flags on the seller after a real sale and requires the buyer to deliver their own bread', async () => {
		const seller = await fixture();
		await finish(seller.user, seller.dinozId, FRUTOX);
		await finish(seller.user, seller.dinozId, VEGETOX);
		const sellerBefore = await row(seller.user);
		const buyer = await fixture(false);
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
			await prisma.dinoz.findUniqueOrThrow({
				where: { id: seller.dinozId },
				include: { status: true }
			})
		).toMatchObject({
			userId: buyer.user.id,
			status: expect.arrayContaining([expect.objectContaining({ statusId: DinozStatusId.MONISL })])
		});
		expect(await row(buyer.user)).toBeNull();
		await prisma.dinoz.update({ where: { id: seller.dinozId }, data: { placeId: PlaceEnum.PORT_MONSTRUEUX } });
		expect((await choose(buyer.user, seller.dinozId, FRUTOX, 'begin', 'why')).statusCode).toBe(400);
		expect(await row(buyer.user)).toBeNull();

		// Use the existing Jovébozé flow on a different eligible Dinoz owned by the buyer.
		const preparer = await dino(buyer.user, PlaceEnum.PORT_DE_PRECHE, false);
		await addStatusToDinoz(preparer, DinozStatusId.RASCAPHANDRE_DECOY);
		await prisma.userItems.create({ data: { userId: buyer.user.id, itemId: Item.HOT_BREAD, quantity: 1 } });
		const entrance = { userId: buyer.user.id, dinozId: preparer, dialogId: JOVEBOZE_ISLAND_DIALOG_ID };
		await selectDialogLink({ ...entrance, phaseId: 'begin', linkId: 'askBread', now: storedAt });
		await selectDialogLink({ ...entrance, phaseId: 'askBread', linkId: 'giveBread', now: storedAt });
		await finish(buyer.user, seller.dinozId, FRUTOX);
		expect((await row(buyer.user))?.state).toMatchObject({
			account: { hotpanConsumedAt: storedAt.toISOString(), mgard1: true }
		});
		expect((await row(buyer.user))?.state).not.toHaveProperty('account.mgard2');
		expect(await row(seller.user)).toEqual(sellerBefore);
	});
});

describe('Monster Island ferry', () => {
	it.each([
		{ label: 'disabled', enabled: false, follower: null, allowed: false },
		{ label: 'eligible leader alone', enabled: true, follower: null, allowed: true },
		{ label: 'fully eligible group', enabled: true, follower: true, allowed: true },
		{ label: 'group with an apt follower without access', enabled: true, follower: false, allowed: false }
	])('enforces the existing route for $label', async ({ enabled, follower, allowed }) => {
		flags.island = enabled;
		const user = await createTestUser({ withTutorial: false });
		const dinozId = await dino(user, PlaceEnum.PORT_DE_PRECHE);
		const followerId = follower === null ? undefined : await dino(user, PlaceEnum.PORT_DE_PRECHE, follower);
		if (followerId) {
			await prisma.dinoz.update({ where: { id: followerId }, data: { leaderId: dinozId } });
		}
		if (!enabled) {
			await prisma.secret.create({ data: { key: 'itinerant', value: String(PlaceEnum.NOWHERE) } });
			const fiche = await server.inject({ method: 'GET', url: `/api/dinoz/fiche/${dinozId}`, headers: auth(user) });
			expect(fiche.statusCode, fiche.body).toBe(200);
			expect(fiche.json<{ borderPlace: number[] }>().borderPlace).not.toContain(PlaceEnum.GO_TO_MONSTER_ISLAND);
		}
		const moved = await server.inject({
			method: 'PUT',
			url: '/api/dinoz/move',
			headers: auth(user),
			payload: { dinozId, placeId: PlaceEnum.GO_TO_MONSTER_ISLAND }
		});
		expect(moved.statusCode, moved.body).toBe(allowed ? 200 : 400);
		const placeId = allowed ? PlaceEnum.PORT_MONSTRUEUX : PlaceEnum.PORT_DE_PRECHE;
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinozId } })).toMatchObject({ placeId });
		if (followerId) {
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: followerId } })).toMatchObject({ placeId });
		}
	});
});
