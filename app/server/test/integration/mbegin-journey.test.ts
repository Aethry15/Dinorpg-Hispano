import {
	MBEGIN_COUSIN_DIALOG_ID as COUSIN,
	MBEGIN_PORT_DIALOG_ID as PORT
} from '@dinorpg/core/models/dialogs/data/mbeginJourney.dialog.js';
import { MBEGIN_OFFER_DIALOG_ID as OFFER } from '@dinorpg/core/models/dialogs/data/mbeginOffer.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DinozState, OfferStatus, type Prisma } from '../../../prisma/index.js';
import {
	listAvailableDialogs,
	resumeDialogPhase,
	selectDialogLink,
	startDialog
} from '../../src/Dialog/Service/dialog.service.js';
import { addStatusToDinoz } from '../../src/Dinoz/Controller/dinozStatus.controller.js';
import { assertMtDungeonEntry, getMtDungeonArchive } from '../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import * as rewards from '../../src/Mission/Controller/mission.rewards.js';
import { prisma } from '../../src/prisma.js';
import { initialMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';
import * as timers from '../../src/Scenario/Service/monislTimer.service.js';
import buildServer from '../../src/server.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const flags = vi.hoisted(() => ({ island: true }));

vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: actual } = await original();
	return {
		default: {
			...actual,
			world: {
				...actual.world,
				get activeFeatures() {
					return flags.island ? [...actual.world.activeFeatures, 'monisl'] : actual.world.activeFeatures;
				}
			}
		}
	};
});

type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; dinozId: number };
let server: FastifyInstance;
const start = new Date('2026-06-01T12:00:00.000Z');
const account = {
	searchStartedAt: start.toISOString(),
	hotpanConsumedAt: start.toISOString(),
	mgard1: true,
	mgard2: true
};
const sharedState = { ...initialMonislScenarioState, account, timers: { mayincaStartedAt: start.toISOString() } };

beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	flags.island = true;
	await cleanDatabase();
	await prisma.secret.create({ data: { key: 'itinerant', value: String(PlaceEnum.NOWHERE) } });
});
afterAll(async () => server.close());

async function dino(user: User, placeId = PlaceEnum.PORT_MONSTRUEUX) {
	const { id } = await createTestDinoz({ userId: user.id, placeId, canRename: false });
	await addStatusToDinoz(id, DinozStatusId.MONISL);
	return { user, dinozId: id };
}

async function accountFixture(paid = true) {
	const user = await createTestUser({ withTutorial: false });
	if (paid) {
		await prisma.userScenario.create({
			data: { userId: user.id, scenarioKey: 'monisl', state: sharedState }
		});
	}
	return dino(user);
}

function at(actor: Actor, dialogId: string, now = start) {
	return { userId: actor.user.id, dinozId: actor.dinozId, dialogId, now };
}

function open(actor: Actor, dialogId: string, now = start) {
	return startDialog(at(actor, dialogId, now));
}

function click(actor: Actor, phase: DialogPhaseResponse, now = start, linkId = phase.links[0].id) {
	return selectDialogLink({
		...at(actor, phase.dialogId, now),
		phaseId: phase.phaseId,
		linkId,
		sequenceProof: phase.links[0]?.sequenceProof
	});
}

function row(actor: Actor, scenarioKey = 'mbegin') {
	return prisma.userScenario.findUnique({
		where: { scenarioKey_userId: { scenarioKey, userId: actor.user.id } }
	});
}

async function beginJourney(actor: Actor) {
	let phase = await open(actor, OFFER);
	for (const link of ['listen', 'yes', 'mission', 'accept']) {
		expect(phase.links.map(item => item.id)).toEqual([link]);
		phase = await click(actor, phase);
	}
	expect(phase.phaseId).toBe('accepted');
	expect(await row(actor)).toMatchObject({ progression: 1 });
}

async function reachMarket(actor: Actor) {
	await beginJourney(actor);
	const port = await open(actor, PORT);
	const instructions = await click(actor, port);
	await click(actor, instructions);
	expect(await row(actor)).toMatchObject({ progression: 3 });
	return dino(actor.user, PlaceEnum.PLACE_DU_MARCHE);
}

const offset = (ms: number) => new Date(start.getTime() + ms);
const HOUR = 3_600_000;

const handBackAt = offset(3 * HOUR + 2);
const stepTenMetadata = {
	startedAt: start.toISOString(),
	waitTwoHoursStartedAt: start.toISOString(),
	waitOneHourStartedAt: offset(2 * HOUR + 1).toISOString()
};

async function readyToDeliver(actor: Actor) {
	await prisma.userScenario.create({ data: { userId: actor.user.id, scenarioKey: 'mbegin', progression: 10 } });
	await prisma.userScenario.update({
		where: { scenarioKey_userId: { scenarioKey: 'monisl', userId: actor.user.id } },
		data: { state: { ...sharedState, mbegin: stepTenMetadata } }
	});
}

function enterSewers(actor: Actor) {
	return server.inject({
		method: 'POST',
		url: '/api/dungeon/mt/start',
		headers: { cookie: createAuthCookie(server, actor.user) },
		payload: { leaderDinozId: actor.dinozId }
	});
}

async function visibleActions(actor: Actor) {
	const response = await server.inject({
		method: 'GET',
		url: '/api/dinoz/fiche/' + actor.dinozId,
		headers: { cookie: createAuthCookie(server, actor.user) }
	});
	expect(response.statusCode, response.body).toBe(200);
	return response.json<{ actions: { name: string }[] }>().actions.map(action => action.name);
}

function checkEntry(actor: Actor, map = 'mbegin_0') {
	return assertMtDungeonEntry(getMtDungeonArchive(), { userId: actor.user.id, leaderDinozId: actor.dinozId }, map);
}

async function experience(actor: Actor) {
	return (
		await prisma.dinoz.findUniqueOrThrow({
			where: { id: actor.dinozId },
			select: { experience: true }
		})
	).experience;
}

describe('mbegin journey', () => {
	it('completes the full journey across Dinoz with strict waits, one XP reward and earned sewer access', async () => {
		const port = await accountFixture();
		await prisma.userItems.create({ data: { userId: port.user.id, itemId: Item.HOT_BREAD, quantity: 2 } });
		const initialItems = await prisma.userItems.findMany({ where: { userId: port.user.id } });
		await beginJourney(port);

		let phase = await open(port, PORT);
		expect(phase).toMatchObject({ phaseId: 'step1', pnj: { gfx: 'filou', image: true } });
		phase = await click(port, phase);
		expect(phase.phaseId).toBe('step2');
		phase = await click(port, phase);
		expect(phase).toMatchObject({
			phaseId: 'step3',
			links: [],
			contextualObjective: { text: 'npc.mbeginJourney.objective.goMarket' }
		});
		expect((await row(port, 'monisl'))?.state).toEqual({ ...sharedState, mbegin: { startedAt: start.toISOString() } });

		const cousin = await dino(port.user, PlaceEnum.PLACE_DU_MARCHE);
		const first = await open(cousin, COUSIN);
		expect(first).toMatchObject({ phaseId: 'step3', links: [{ id: 'askCousin' }] });
		phase = await click(cousin, first);
		expect(phase.phaseId).toBe('step5');
		const firstSnapshot = await row(port, 'monisl');
		await expect(click(cousin, first, offset(1))).rejects.toThrow();
		expect(await open(cousin, COUSIN, offset(2 * HOUR - 1))).toMatchObject({
			links: [{ id: 'refreshWait' }],
			contextualObjective: { remainingWaitMs: 1 }
		});
		const atBoundary = await open(cousin, COUSIN, offset(2 * HOUR));
		expect(atBoundary).toMatchObject({ links: [{ id: 'refreshWait' }], contextualObjective: { remainingWaitMs: 0 } });
		expect(await row(port, 'monisl')).toEqual(firstSnapshot);
		const ready = offset(2 * HOUR + 1);
		phase = await click(cousin, atBoundary, ready);
		expect(phase.links[0].id).toBe('finishFirstWait');
		expect(await row(port, 'monisl')).toEqual(firstSnapshot);
		phase = await click(cousin, phase, ready);
		expect(phase.phaseId).toBe('step6');
		phase = await click(cousin, phase, ready);
		expect(phase.phaseId).toBe('step7');
		const secondSnapshot = await row(port, 'monisl');
		await expect(click(cousin, phase, ready, 'askAgain')).rejects.toThrow();
		expect(secondSnapshot?.state).toMatchObject({
			mbegin: {
				startedAt: start.toISOString(),
				waitTwoHoursStartedAt: start.toISOString(),
				waitOneHourStartedAt: ready.toISOString()
			}
		});

		const another = await dino(port.user, PlaceEnum.PLACE_DU_MARCHE);
		expect(await open(another, COUSIN, offset(3 * HOUR))).toMatchObject({
			phaseId: 'step7',
			links: [{ id: 'refreshWait' }],
			contextualObjective: { remainingWaitMs: 1 }
		});
		expect(await open(another, COUSIN, offset(3 * HOUR + 1))).toMatchObject({
			links: [{ id: 'refreshWait' }],
			contextualObjective: { remainingWaitMs: 0 }
		});
		const done = offset(3 * HOUR + 2);
		phase = await open(another, COUSIN, done);
		expect(await row(port, 'monisl')).toEqual(secondSnapshot);
		expect(phase.links[0].id).toBe('finishSecondWait');
		phase = await click(another, phase, done);
		expect(phase.phaseId).toBe('step8');
		phase = await click(another, phase, done);
		expect(phase.phaseId).toBe('step9');
		phase = await click(another, phase, done);
		expect(phase).toMatchObject({
			phaseId: 'step10',
			links: [],
			contextualObjective: { text: 'npc.mbeginJourney.objective.returnPort' }
		});
		await expect(click(another, phase, done, 'handBack')).rejects.toThrow();
		const pending = await row(port);
		expect(pending?.progression).toBe(10);
		expect(await visibleActions(port)).not.toContain('dungeon_enter');
		expect((await enterSewers(port)).statusCode).toBe(403);
		const finisher = await dino(port.user);
		const follower = await dino(port.user);
		await prisma.dinoz.update({ where: { id: follower.dinozId }, data: { leaderId: finisher.dinozId } });
		const readyToHandBack = await open(finisher, PORT, done);
		expect(readyToHandBack).toMatchObject({ phaseId: 'step10', links: [{ id: 'handBack' }] });
		expect(await open(finisher, PORT, done)).toMatchObject({ phaseId: 'step10' });
		expect(await row(port)).toEqual(pending);
		const beforeReward = await row(port, 'monisl');
		const completed = await click(finisher, readyToHandBack, done);
		expect(completed).toMatchObject({
			phaseId: 'step13',
			links: [],
			contextualObjective: { text: 'npc.mbeginJourney.objective.enterSewers' }
		});
		expect(await row(port)).toMatchObject({ progression: 13 });
		expect((await row(port, 'monisl'))?.state).toEqual({
			...sharedState,
			mbegin: {
				...stepTenMetadata,
				completedAt: done.toISOString(),
				xpRecipientDinozId: finisher.dinozId,
				xpAwardedAt: done.toISOString()
			}
		});
		expect(beforeReward?.state).toMatchObject({ mbegin: stepTenMetadata });
		const rewarded = await row(port, 'monisl');
		await expect(click(finisher, readyToHandBack, done)).rejects.toThrow();
		expect(await row(port, 'monisl')).toEqual(rewarded);
		expect(await experience(finisher)).toBe(5);
		expect(await experience(follower)).toBe(0);
		expect(await experience(port)).toBe(0);
		await expect(checkEntry(finisher)).resolves.toBeUndefined();
		expect(await visibleActions(port)).toContain('dungeon_enter');
		const entry = await enterSewers(port);
		expect(entry.statusCode, entry.body).toBe(201);
		expect(entry.json()).toMatchObject({ mapId: 'mbegin_0' });
		expect(await prisma.mtDungeonProgress.count({ where: { userId: port.user.id, dungeonId: 'mbegin' } })).toBe(0);
		expect(await prisma.dinozMissions.count({ where: { missionKey: 'mbegin' } })).toBe(0);
		expect(await prisma.userItems.findMany({ where: { userId: port.user.id } })).toEqual(initialItems);
		expect(await prisma.dinoz.findUnique({ where: { id: another.dinozId }, select: { experience: true } })).toEqual({
			experience: 0
		});
	});

	it('carries the contextual objective and signed action through the player HTTP routes', async () => {
		const actor = await accountFixture();
		await beginJourney(actor);
		const headers = { cookie: createAuthCookie(server, actor.user) };
		const query = '?dinozId=' + actor.dinozId;
		const base = '/api/dialog/' + PORT;
		const listing = await server.inject({ method: 'GET', url: '/api/dialog/' + query, headers });
		expect(listing.statusCode, listing.body).toBe(200);
		expect(listing.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: PORT })]));
		const opening = await server.inject({ method: 'POST', url: base + '/start' + query, headers });
		expect(opening.statusCode, opening.body).toBe(200);
		const phase = opening.json<DialogPhaseResponse>();
		expect(phase).toMatchObject({
			phaseId: 'step1',
			contextualObjective: { text: 'npc.mbeginJourney.objective.talkPort' },
			links: [{ id: 'instructions', sequenceProof: expect.any(String) }]
		});
		const response = await server.inject({
			method: 'POST',
			url: base + '/links/instructions' + query,
			headers,
			payload: { phaseId: phase.phaseId, sequenceProof: phase.links[0].sequenceProof }
		});
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toMatchObject({ phaseId: 'step2' });
		expect(await row(actor)).toMatchObject({ progression: 2 });
	});

	it('blocks forged, missing, cross-Dinoz proofs and direct resume without changing progress', async () => {
		const actor = await accountFixture();
		await beginJourney(actor);
		const opening = await open(actor, PORT);
		const other = await dino(actor.user);
		const before = await row(actor);
		await expect(click(actor, opening, start, 'takeBriefcase')).rejects.toThrow();
		await expect(click(other, opening)).rejects.toThrow();
		const { phaseId } = opening;
		const request = { ...at(actor, PORT), phaseId, linkId: 'instructions' };
		await expect(selectDialogLink(request)).rejects.toThrow();
		await expect(selectDialogLink({ ...request, sequenceProof: 'invalid' })).rejects.toThrow();
		await expect(resumeDialogPhase(request)).rejects.toThrow();
		expect(await row(actor)).toEqual(before);
	});

	it('serializes competing first-wait requests and does not reset the winning clock', async () => {
		const port = await accountFixture();
		const first = await reachMarket(port);
		const second = await dino(port.user, PlaceEnum.PLACE_DU_MARCHE);
		const [a, b] = await Promise.all([open(first, COUSIN), open(second, COUSIN)]);
		const results = await Promise.allSettled([click(first, a), click(second, b)]);
		expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect(await row(port)).toMatchObject({ progression: 5 });
		const snapshot = await row(port, 'monisl');
		expect(snapshot?.state).toMatchObject({ mbegin: { waitTwoHoursStartedAt: start.toISOString() } });
		await expect(click(first, a, offset(1))).rejects.toThrow();
		expect(await row(port, 'monisl')).toEqual(snapshot);
	});

	it('rolls back a transition and its timer when the timer write fails', async () => {
		const port = await accountFixture();
		const market = await reachMarket(port);
		const phase = await open(market, COUSIN);
		const before = await row(port, 'monisl');
		const spy = vi.spyOn(timers, 'startMonislMbeginTimerTx').mockImplementationOnce(async (tx, userId) => {
			expect(
				await tx.userScenario.findUnique({
					where: { scenarioKey_userId: { scenarioKey: 'mbegin', userId } }
				})
			).toMatchObject({ progression: 5 });
			throw new Error('forced timer write failure');
		});
		try {
			await expect(click(market, phase)).rejects.toThrow('forced timer write failure');
			expect(await row(port)).toMatchObject({ progression: 3 });
			expect(await row(port, 'monisl')).toEqual(before);
			expect((await click(market, phase, offset(1))).phaseId).toBe('step5');
		} finally {
			spy.mockRestore();
		}
	});

	it.each([
		'disabled',
		'foreign',
		'missing access',
		'unpaid',
		'missing mgard1',
		'missing mgard2',
		'v1',
		'dead',
		'selling',
		'concentrating',
		'wrong location'
	] as const)('hides and rejects the journey when %s, preserving stored progress', async reason => {
		const owner = await accountFixture();
		await beginJourney(owner);
		const proof = await open(owner, PORT);
		let actor = owner;
		let replacement: Prisma.InputJsonObject | undefined;
		const id = owner.dinozId;
		switch (reason) {
			case 'disabled':
				flags.island = false;
				break;
			case 'foreign':
				actor = { ...owner, user: await createTestUser() };
				break;
			case 'missing access':
				await prisma.dinozStatus.deleteMany({ where: { dinozId: id } });
				break;
			case 'unpaid':
				replacement = { ...sharedState, account: { mgard1: true, mgard2: true } };
				break;
			case 'missing mgard1':
				replacement = { ...sharedState, account: { ...account, mgard1: false } };
				break;
			case 'missing mgard2':
				replacement = { ...sharedState, account: { ...account, mgard2: false } };
				break;
			case 'v1':
				replacement = { version: 1, account, timers: {}, mbegin: {}, milestones: {}, cuzco: {} };
				break;
			case 'dead':
				await prisma.dinoz.update({ where: { id }, data: { life: 0 } });
				break;
			case 'selling':
				await prisma.dinoz.update({ where: { id }, data: { state: DinozState.selling } });
				break;
			case 'concentrating':
				await prisma.dinozConcentration.create({
					data: { dinoz: { connect: { id } }, session: { create: { scopeKey: 'j62' } } }
				});
				break;
			case 'wrong location':
				await prisma.dinoz.update({ where: { id }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
				break;
		}
		if (replacement) {
			await prisma.userScenario.update({
				where: { scenarioKey_userId: { scenarioKey: 'monisl', userId: owner.user.id } },
				data: { state: replacement }
			});
		}
		const [progress, snapshot] = await Promise.all([row(owner), row(owner, 'monisl')]);
		const list = listAvailableDialogs({ userId: actor.user.id, dinozId: actor.dinozId, now: start });
		if (reason === 'foreign') await expect(list).rejects.toThrow();
		else expect((await list).map(dialog => dialog.id)).not.toContain(PORT);
		await expect(open(actor, PORT)).rejects.toThrow();
		await expect(click(actor, proof)).rejects.toThrow();
		expect(await row(owner)).toEqual(progress);
		expect(await row(owner, 'monisl')).toEqual(snapshot);
	});

	it.each(['same Dinoz', 'two Dinoz'] as const)(
		'grants exactly one final XP award with concurrent requests from %s',
		async mode => {
			const actor = await accountFixture();
			await readyToDeliver(actor);
			const other = mode === 'same Dinoz' ? actor : await dino(actor.user);
			const [a, b] = await Promise.all([open(actor, PORT, handBackAt), open(other, PORT, handBackAt)]);
			const results = await Promise.allSettled([click(actor, a, handBackAt), click(other, b, handBackAt)]);
			expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
			const winner = results[0].status === 'fulfilled' ? actor : other;
			expect(await experience(winner)).toBe(5);
			if (mode === 'two Dinoz') expect(await experience(winner === actor ? other : actor)).toBe(0);
			expect(await row(actor)).toMatchObject({ progression: 13 });
			expect((await row(actor, 'monisl'))?.state).toMatchObject({
				mbegin: {
					xpRecipientDinozId: winner.dinozId,
					completedAt: handBackAt.toISOString(),
					xpAwardedAt: handBackAt.toISOString()
				}
			});
		}
	);

	it('rolls back final progression and XP after the reward update fails, then accepts a verified retry', async () => {
		const actor = await accountFixture();
		await readyToDeliver(actor);
		const phase = await open(actor, PORT, handBackAt);
		const prior = await row(actor, 'monisl');
		const actualReward = rewards.applyMissionXpReward;
		const spy = vi.spyOn(rewards, 'applyMissionXpReward').mockImplementationOnce(async (tx, dinozId, xp) => {
			expect(
				await tx.userScenario.findUnique({
					where: {
						scenarioKey_userId: { scenarioKey: 'mbegin', userId: actor.user.id }
					}
				})
			).toMatchObject({ progression: 13 });
			await actualReward(tx, dinozId, xp);
			expect(await tx.dinoz.findUnique({ where: { id: dinozId } })).toMatchObject({ experience: 5 });
			throw new Error('forced final reward write failure');
		});
		try {
			await expect(click(actor, phase, handBackAt)).rejects.toThrow('forced final reward write failure');
			expect(await row(actor)).toMatchObject({ progression: 10 });
			expect(await row(actor, 'monisl')).toEqual(prior);
			expect(await experience(actor)).toBe(0);
			const retry = offset(3 * HOUR + 3);
			expect(await click(actor, phase, retry)).toMatchObject({ phaseId: 'step13' });
			expect(await experience(actor)).toBe(5);
			expect((await row(actor, 'monisl'))?.state).toMatchObject({
				mbegin: { ...stepTenMetadata, completedAt: retry.toISOString() }
			});
		} finally {
			spy.mockRestore();
		}
	});

	it('rejects hand-back before stage ten and from the wrong location', async () => {
		const actor = await accountFixture();
		const early = await reachMarket(actor);
		await expect(click(early, await open(early, COUSIN), start, 'handBack')).rejects.toThrow();
		expect(await row(actor)).toMatchObject({ progression: 3 });
		const finisher = await accountFixture();
		await readyToDeliver(finisher);
		const proof = await open(finisher, PORT, handBackAt);
		await prisma.dinoz.update({ where: { id: finisher.dinozId }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
		await expect(click(finisher, proof, handBackAt)).rejects.toThrow();
		expect(await row(finisher)).toMatchObject({ progression: 10 });
		expect(await experience(finisher)).toBe(0);
	});

	it('requires individual access and valid shared v2 for the real sewer route, leaving other entrances unchanged', async () => {
		const actor = await accountFixture();
		await readyToDeliver(actor);
		await click(actor, await open(actor, PORT, handBackAt), handBackAt);
		const v2 = (await row(actor, 'monisl'))?.state as Prisma.InputJsonObject;
		const follower = await dino(actor.user);
		await prisma.dinoz.update({ where: { id: follower.dinozId }, data: { leaderId: actor.dinozId } });
		await prisma.dinozStatus.deleteMany({ where: { dinozId: follower.dinozId } });
		expect((await enterSewers(actor)).statusCode).toBe(403);
		await prisma.dinoz.update({ where: { id: follower.dinozId }, data: { leaderId: null } });
		expect((await enterSewers(follower)).statusCode).toBe(403);

		const foreign = await accountFixture();
		expect((await enterSewers(foreign)).statusCode).toBe(403);
		flags.island = false;
		expect((await enterSewers(actor)).statusCode).toBe(403);
		const pylon = await dino(foreign.user, PlaceEnum.PYLONES_DE_MAGNETITES);
		await expect(checkEntry(pylon, 'stepp_0')).resolves.toBeUndefined();
		await expect(checkEntry(pylon, 'stepp_1')).rejects.toThrow('non-entry-stage');
		flags.island = true;
		for (const state of [
			{ ...v2, mbegin: stepTenMetadata },
			{ version: 1, account, timers: {}, mbegin: {}, milestones: {}, cuzco: {} }
		]) {
			await prisma.userScenario.update({
				where: { scenarioKey_userId: { scenarioKey: 'monisl', userId: actor.user.id } },
				data: { state }
			});
			expect(await visibleActions(actor)).not.toContain('dungeon_enter');
			expect((await enterSewers(actor)).statusCode).toBe(403);
			expect((await row(actor, 'monisl'))?.state).toEqual(state);
		}
		expect(await prisma.mtDungeonRun.count()).toBe(0);
	});

	it('retains completion and its one XP award after a real transfer without unlocking sewers for the buyer', async () => {
		const port = await accountFixture();
		const seller = await dino(port.user);
		await readyToDeliver(seller);
		const proof = await open(seller, PORT, handBackAt);
		const alternate = await open(port, PORT, handBackAt);
		await click(seller, proof, handBackAt);
		await prisma.dinoz.update({ where: { id: seller.dinozId }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
		const [progress, snapshot] = await Promise.all([row(seller), row(seller, 'monisl')]);
		const buyer = await accountFixture(false);
		await dino(buyer.user, PlaceEnum.PLACE_DU_MARCHE);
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
			headers: { cookie: createAuthCookie(server, seller.user) },
			payload: { dinozId: seller.dinozId, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		expect(published.statusCode, published.body).toBe(200);
		const offerId = published.json<{ id: number }>().id;
		const headers = { cookie: createAuthCookie(server, buyer.user) };
		const bid = await server.inject({
			method: 'POST',
			url: '/api/market/' + offerId + '/bid',
			headers,
			payload: { value: Math.ceil(MARKET_MIN_VALUE / 1_000) }
		});
		expect(bid.statusCode, bid.body).toBe(200);
		await prisma.offer.update({ where: { id: offerId }, data: { endDate: new Date(Date.now() - 1_000) } });
		expect(await expireMarketOffer(offerId)).toBe(true);
		const claim = await server.inject({ method: 'POST', url: '/api/market/' + offerId + '/claim', headers });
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
		await prisma.dinoz.update({ where: { id: seller.dinozId }, data: { placeId: PlaceEnum.PORT_MONSTRUEUX } });
		await expect(open(transferred, PORT, handBackAt)).rejects.toThrow();
		await expect(click(transferred, proof, handBackAt)).rejects.toThrow();
		await expect(click(port, alternate, handBackAt)).rejects.toThrow();
		expect(await experience(transferred)).toBe(5);
		expect(await experience(port)).toBe(0);
		expect((await enterSewers(transferred)).statusCode).toBe(403);
		await expect(checkEntry(port)).resolves.toBeUndefined();
		expect(await row(buyer)).toBeNull();
		expect(await row(buyer, 'monisl')).toBeNull();
		expect(await row(seller)).toEqual(progress);
		expect(await row(seller, 'monisl')).toEqual(snapshot);
	});
});
