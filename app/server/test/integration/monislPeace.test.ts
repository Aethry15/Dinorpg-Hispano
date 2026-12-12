import { randomUUID } from 'node:crypto';

import {
	peaceCast,
	type peaceConversations,
	peaceInterventions
} from '@dinorpg/core/models/dialogs/data/monislPeace.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Ingredient } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { MARKET_EXPIRATION_JOB_KEY, MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { pepperMissions } from '@dinorpg/core/models/missions/data/pepper.missions.js';
import type {
	MissionInteractionCompleteResponse,
	MissionInteractionStartResponse
} from '@dinorpg/core/models/missions/missionInteraction.js';
import type { PmiMissionAccountOverview, PmiMissionGroup } from '@dinorpg/core/models/missions/missionResponse.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { getEffectiveArmor } from '@dinorpg/core/models/skills/getSpecialStats.js';
import { parseCondition } from '@dinorpg/core/models/utils/conditions/parseConditions.js';
import { getLevelXp } from '@dinorpg/core/utils/dinozUtils.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { DinozState, GameLogType } from '../../../prisma/index.js';
import { buildDialogContext } from '../../src/Dialog/Controller/dialog.context.js';
import { getDinozFightDataRequest } from '../../src/Dinoz/Controller/getDinozFight.controller.js';
import { calculateFightVsMonsters, rewardFightVsMonstersTx } from '../../src/Fight/Service/fight.service.js';
import { expireMarketOffer } from '../../src/Market/Service/expireMarketOffers.service.js';
import { getMissionDefinitionByKey } from '../../src/Mission/Controller/mission.registry.js';
import { applyMissionRewards } from '../../src/Mission/Controller/mission.rewards.js';
import { prisma } from '../../src/prisma.js';
import * as scenario from '../../src/Scenario/Service/monislScenarioState.service.js';
import * as trainingMilestone from '../../src/Scenario/Service/monislTrainingMilestone.service.js';
import buildServer from '../../src/server.js';
import { checkDialogCondition } from '../../src/utils/conditions/checkDialogCondition.js';
import { withUserGameplayTransaction } from '../../src/utils/database/userGameplayLock.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const feature = vi.hoisted(() => ({ monisl: true }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return feature.monisl ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const seed = Ingredient.GRAINE_DE_DEVOREUSE;
const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const access = DinozStatusId.MONISL;
const palace = PlaceEnum.PALAIX_D_ANTRAXOV;
const grotox = PlaceEnum.PALAIS_DU_GROTOX;
const ruins = PlaceEnum.RUINES_DE_CUSCOUZ;
const elite = PlaceEnum.CAMP_D_ELITE;
const forest = PlaceEnum.FORET_KAZE_KAMI;
const outpost = PlaceEnum.AVANT_POSTE_VEGETOX;
const seedDialog = 'monisl_antraxov_seed';
const pmiDialog = 'monisl_grotox_pmi';
const training = 'monisl_antraxov_training';
const cure = 'monisl_antraxov_cure';
const meeting = 'monisl_peace_meeting';
const pepper = 'monisl_pepper';
const glove = 'monisl_antraxov_glove';
const seedSteps = ['ask', 'explain', 'euh', 'how', 'what', 'whatfor', 'where', 'ok'];
type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; id: number };
type DialogId = keyof typeof peaceConversations;
let server: FastifyInstance;

async function openServer() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}
beforeAll(openServer);
beforeEach(async () => {
	feature.monisl = true;
	await cleanDatabase();
});
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

async function dinoz(user: User, placeId: PlaceEnum, statuses = [access, curse]): Promise<Actor> {
	const saved = await createTestDinoz({
		userId: user.id,
		placeId,
		canRename: false,
		fight: true,
		remaining: 100,
		level: 30,
		life: 100_000,
		maxLife: 100_500,
		nbrUpFire: 600,
		nbrUpWood: 600,
		nbrUpWater: 600,
		nbrUpLightning: 600,
		nbrUpAir: 600
	});
	if (statuses.length)
		await prisma.dinozStatus.createMany({ data: statuses.map(statusId => ({ dinozId: saved.id, statusId })) });
	return { user, id: saved.id };
}
async function story(progression: number, place = palace, statuses = [access, curse]) {
	const user = await createTestUser({ withTutorial: false });
	await prisma.userScenario.create({
		data: { userId: user.id, scenarioKey: 'monisl', progression, state: scenario.initialMonislScenarioState }
	});
	return dinoz(user, place, statuses);
}

function api(a: Actor, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, payload, headers: { cookie: createAuthCookie(server, a.user) } });
}
function json<T = unknown>(res: Awaited<ReturnType<typeof api>>) {
	expect(res.statusCode, res.body).toBe(200);
	return res.json<T>();
}
const open = (a: Actor, id: DialogId) => api(a, 'POST', `/api/dialog/${id}/start?dinozId=${a.id}`);
const first = async (a: Actor, id: DialogId) => json<DialogPhaseResponse>(await open(a, id));
const click = (
	a: Actor,
	p: DialogPhaseResponse,
	id: string,
	proof = p.links.find(link => link.id === id)?.sequenceProof
) =>
	api(a, 'POST', `/api/dialog/${p.dialogId}/links/${encodeURIComponent(id)}?dinozId=${a.id}`, {
		phaseId: p.phaseId,
		sequenceProof: proof
	});
async function choose(a: Actor, p: DialogPhaseResponse, ...ids: string[]) {
	for (const id of ids) p = json<DialogPhaseResponse>(await click(a, p, id));
	return p;
}
const progress = (a: Actor) => scenario.readMonislScenarioState(prisma, a.user.id);
const seedWhere = (a: Actor) => ({ ingredientId_userId: { userId: a.user.id, ingredientId: seed } });
const stock = (a: Actor) => prisma.userIngredients.findUniqueOrThrow({ where: seedWhere(a) });
const status = (a: Actor) => prisma.dinozStatus.findMany({ where: { dinozId: a.id }, orderBy: { statusId: 'asc' } });
const ownedPmi = (a: Actor) => prisma.userRewards.count({ where: { userId: a.user.id, rewardId: Reward.PMI } });
const pmiAccount = (a: Actor) => api(a, 'GET', '/api/missions/pmi');
const pmiDinoz = (a: Actor, id = a.id) => api(a, 'GET', `/api/missions/dinoz/${id}/pmi`);
const go = async (a: Actor) => choose(a, await first(a, training), 'ok', 'why', 'go');
const take = async (a: Actor) => choose(a, await first(a, pmiDialog), 'obj', 'take');
async function offerCure(a: Actor) {
	const p = await choose(a, await first(a, cure), 'heal2');
	return { p, yes: p.links.find(link => link.id.startsWith('yes:'))!.id };
}

async function move(a: Actor, ...places: PlaceEnum[]) {
	for (const placeId of places) {
		// Each travel fixture restores only the ordinary action spent by an incidental encounter.
		await prisma.dinoz.updateMany({ where: { id: a.id, fight: false }, data: { fight: true } });
		json(await api(a, 'PUT', '/api/dinoz/move', { dinozId: a.id, placeId, autoReequip: false }));
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({
			placeId: Object.values(placeListv2).find(place => place.placeId === placeId)?.gotoPlaceId ?? placeId
		});
	}
}

it('runs 12→17 through real dialogues and travel, with both palaces and all eleven interventions', async () => {
	const a = await story(12, palace, [access]);
	await prisma.monislDungeonCompletion.create({
		data: { userId: a.user.id, dungeonId: 'mquetz', finalMapId: 'mquetz_0' }
	});
	await prisma.userIngredients.create({ data: { userId: a.user.id, ingredientId: seed, quantity: 2 } });
	await choose(a, await first(a, seedDialog), ...seedSteps, 'give');
	expect(await progress(a)).toMatchObject({ progression: 13 });
	expect((await stock(a)).quantity).toBe(1);
	await choose(a, await first(a, 'monisl_antraxov_truce'), 'thx');
	expect(await progress(a)).toMatchObject({ progression: 14 });
	await move(a, elite, ruins, forest, grotox);
	await choose(a, await first(a, 'monisl_grotox_truce'), 'thx');
	expect(await progress(a)).toMatchObject({ progression: 15 });
	await move(a, forest, ruins);
	const before = await prisma.dinoz.findUnique({ where: { id: a.id } });
	const accounts = await prisma.userWallet.findMany({ where: { userId: a.user.id }, orderBy: { id: 'asc' } });
	const visits = await prisma.fightArchive.count();
	let scene = await choose(a, await first(a, meeting), 'watch');
	expect(peaceCast.flat()).toHaveLength(8);
	for (const [index, id] of peaceInterventions.entries()) {
		const speaker = id === 'end_come' ? 'hindy' : id.startsWith('end_grotox') ? 'grotox' : 'antraxov';
		expect(scene).toMatchObject({ phaseId: id, actions: {}, peaceScene: { speaker } });
		expect(scene.text).toBe(`npc.monislPeace.${meeting}.${id}`);
		if (id === 'end_antrax3') {
			await server.close();
			await openServer();
			expect(await progress(a)).toMatchObject({ progression: 15 });
			const reopened = await first(a, meeting);
			expect(reopened.phaseId).toBe('begin');
			expect((await choose(a, reopened, 'watch')).phaseId).toBe(peaceInterventions[0]);
		}
		if (index < peaceInterventions.length - 1) scene = await choose(a, scene, peaceInterventions[index + 1]!);
	}
	expect(await progress(a)).toMatchObject({ progression: 15 });
	expect((await first(a, meeting)).phaseId).toBe('begin');
	await Promise.all([choose(a, scene, 'confirm'), choose(a, scene, 'confirm')]);
	const completed = await progress(a);
	expect(completed).toMatchObject({ progression: 16 });
	if (completed.kind !== 'v2') throw new Error('Missing v2 scenario after the peace meeting');
	expect(completed.state.operations.filter(operation => operation.operationId === 'j12-' + meeting)).toHaveLength(1);
	expect(await prisma.dinoz.findUnique({ where: { id: a.id } })).toEqual(before);
	expect(await prisma.userWallet.findMany({ where: { userId: a.user.id }, orderBy: { id: 'asc' } })).toEqual(accounts);
	expect(await prisma.fightArchive.count()).toBe(visits);
	await move(a, forest, grotox);
	await take(a);
	expect(await progress(a)).toMatchObject({ progression: 16, state: { milestones: {} } });
	await move(a, forest, ruins, elite, palace);
	await go(a);
	expect(await progress(a)).toMatchObject({
		progression: 17,
		state: { milestones: { mainStoryCompletedAt: expect.any(String) } }
	});
	await move(a, outpost);
});

it('does not consume a missing seed, during opening, or twice across concurrent deliveries and replay', async () => {
	const a = await story(12);
	const b = await dinoz(a.user, palace);
	const p = await choose(a, await first(a, seedDialog), ...seedSteps);
	expect(await progress(a)).toMatchObject({ progression: 12 });
	expect((await choose(a, p, 'give')).phaseId).toBe('missingSeed');
	await prisma.userIngredients.create({ data: { userId: a.user.id, ingredientId: seed, quantity: 2 } });
	const other = await choose(b, await first(b, seedDialog), ...seedSteps);
	await Promise.all([choose(a, p, 'give'), choose(b, other, 'give')]);
	await choose(a, p, 'give');
	expect((await stock(a)).quantity).toBe(1);
	expect(await progress(a)).toMatchObject({ progression: 13, state: { operations: [expect.any(Object)] } });
});

it('discards the seed transition receipt when the seed write fails and allows a clean retry', async () => {
	const a = await story(12);
	await prisma.userIngredients.create({ data: { userId: a.user.id, ingredientId: seed, quantity: 1 } });
	const p = await choose(a, await first(a, seedDialog), ...seedSteps);
	const original = scenario.transitionMonislScenarioTx;
	const fail = vi.spyOn(scenario, 'transitionMonislScenarioTx').mockImplementationOnce(async (...args) => {
		const result = await original(...args);
		await args[0].userIngredients.update({ where: seedWhere(a), data: { quantity: 0 } });
		return result;
	});
	try {
		expect((await click(a, p, 'give')).statusCode).toBe(409);
		expect(await progress(a)).toMatchObject({ progression: 12, state: { operations: [] } });
		expect((await stock(a)).quantity).toBe(1);
	} finally {
		fail.mockRestore();
	}
	await choose(a, p, 'give');
	expect((await stock(a)).quantity).toBe(0);
});

it('rejects bypass, foreign proofs, missing access and wrong location or stage', async () => {
	const a = await story(12);
	const b = await dinoz(a.user, palace);
	const foreign = await story(12);
	const p = await first(a, seedDialog);
	expect((await click(a, p, 'give', p.links[0]?.sequenceProof)).statusCode).toBeGreaterThanOrEqual(400);
	for (const notTheSender of [b, foreign])
		expect((await click(notTheSender, p, 'ask')).statusCode).toBeGreaterThanOrEqual(400);
	expect((await open(a, training)).statusCode).toBe(409);
	expect((await open(await dinoz(a.user, palace, []), seedDialog)).statusCode).toBe(409);
	expect((await open(await dinoz(a.user, grotox), seedDialog)).statusCode).toBe(409);
	expect(await progress(foreign)).toMatchObject({ progression: 12 });
});

it('blocks new scenes and signed writes while MONISL is off', async () => {
	const a = await story(16, grotox);
	const p = await choose(a, await first(a, pmiDialog), 'obj');
	feature.monisl = false;
	expect((await open(a, pmiDialog)).statusCode).toBe(409);
	expect((await click(a, p, 'take')).statusCode).toBe(409);
	expect(await ownedPmi(a)).toBe(0);
});

it('persists PMI once across accounts, restart and concurrent replays, and evaluates both collection predicates', async () => {
	const a = await story(16, grotox);
	const b = await dinoz(a.user, grotox);
	const foreign = await story(16, grotox);
	const condition = async () => {
		const context = await buildDialogContext(prisma, {
			userId: a.user.id,
			dinozId: a.id,
			dialog: { id: pmiDialog, place: grotox }
		});
		return [
			checkDialogCondition(parseCondition('collec(pmi)'), context),
			checkDialogCondition(parseCondition('!collec(pmi)'), context)
		];
	};
	expect(await condition()).toEqual([false, true]);
	const p = await choose(a, await first(a, pmiDialog), 'obj');
	const q = await choose(b, await first(b, pmiDialog), 'obj');
	const result = await Promise.all([choose(a, p, 'take'), choose(b, q, 'take')]);
	for (const phase of result) expect(phase.actions).toEqual({ collectedRewardId: 17 });
	await server.close();
	await openServer();
	expect((await first(a, pmiDialog)).phaseId).toBe('thanks');
	await choose(a, p, 'take');
	expect(await ownedPmi(a)).toBe(1);
	expect(await ownedPmi(foreign)).toBe(0);
	expect(await condition()).toEqual([true, false]);
});

it('completes N89 and N49 when the last cursed Dinoz is cured before claiming PMI', async () => {
	const a = await story(16);
	const other = await dinoz(a.user, palace);
	await prisma.dinozStatus.create({ data: { dinozId: a.id, statusId: DinozStatusId.CURSED } });
	await go(a);
	const stage17 = await progress(a);
	expect(stage17).toMatchObject({ progression: 17, state: { milestones: {} } });
	const before = await prisma.dinoz.findUnique({ where: { id: a.id } });
	const firstCure = await offerCure(a);
	const [cured, repeated] = await Promise.all([
		choose(a, firstCure.p, firstCure.yes),
		choose(a, firstCure.p, firstCure.yes)
	]);
	expect(cured).toEqual(repeated);
	expect((await status(a)).map(x => x.statusId)).toEqual(expect.arrayContaining([access, DinozStatusId.CURSED]));
	expect((await status(a)).map(x => x.statusId)).not.toContain(curse);
	expect((await status(other)).map(x => x.statusId)).toContain(curse);
	expect(await prisma.dinoz.findUnique({ where: { id: a.id } })).toEqual(before);
	expect(
		getEffectiveArmor(
			1.3,
			(await status(a)).some(x => x.statusId === curse)
		)
	).toBeCloseTo(0.3);
	const last = await offerCure(other);
	await choose(other, last.p, last.yes);
	expect(await prisma.dinozStatus.count({ where: { statusId: curse, dinoz: { userId: a.user.id } } })).toBe(0);
	expect(await progress(a)).toEqual(stage17);
	await move(a, outpost, PlaceEnum.AVANT_POSTE_FRUTOX, grotox);
	await take(a);
	expect(await progress(a)).toMatchObject({
		progression: 17,
		state: { milestones: { mainStoryCompletedAt: expect.any(String) } }
	});
});

it('validates curse and mcapt4 per Dinoz and prevents stale signed cures of a later application', async () => {
	const a = await story(17);
	await prisma.dinozMissions.create({ data: { dinozId: a.id, missionKey: 'mcapt4', isCompleted: true } });
	expect((await open(a, cure)).statusCode).toBe(409);
	const b = await dinoz(a.user, palace);
	const { p, yes } = await offerCure(b);
	await choose(b, p, 'no');
	expect((await status(b)).some(s => s.statusId === curse)).toBe(true);
	await choose(b, p, yes);
	await prisma.dinozStatus.create({ data: { dinozId: b.id, statusId: curse } });
	expect((await click(b, p, yes)).statusCode).toBe(409);
	expect((await status(b)).some(s => s.statusId === curse)).toBe(true);
	const at18 = await story(18);
	await prisma.dinozMissions.create({ data: { dinozId: at18.id, missionKey: 'mcapt4', isCompleted: true } });
	expect((await first(at18, cure)).links.map(link => link.id)).toEqual(['heal2']);
});

it('restores publication eligibility via the actual cure and preserves other restrictions', async () => {
	const a = await story(17);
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
	const publish = () =>
		api(a, 'PUT', '/api/market/', { dinozId: a.id, items: [], ingredients: [], total: MARKET_MIN_VALUE });
	const subject = await offerCure(a);
	// The two locations are far apart. Isolate these two operations with a known location fixture.
	await prisma.dinoz.update({ where: { id: a.id }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
	const denied = await publish();
	expect(denied.statusCode, denied.body).toBe(409);
	expect(denied.json()).toMatchObject({ code: 'demyomRestriction.sell' });
	expect((await click(a, subject.p, subject.yes)).statusCode).toBe(409);
	await prisma.dinoz.update({ where: { id: a.id }, data: { placeId: palace } });
	await choose(a, subject.p, subject.yes);
	await prisma.dinoz.update({ where: { id: a.id }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
	json(await publish());
});

it('serves only owned Dinoz with PMI and limits rewards to visible completed missions', async () => {
	const a = await story(16, grotox, [access]);
	const b = await dinoz(a.user, PlaceEnum.DINOVILLE, []);
	const foreign = await story(16, grotox);
	expect((await pmiDinoz(a, b.id)).statusCode).toBe(403);
	await take(a);
	expect((await pmiDinoz(a, foreign.id)).statusCode).toBe(403);
	expect((await pmiDinoz(foreign, a.id)).statusCode).toBe(403);
	await prisma.dinozMissions.create({ data: { dinozId: b.id, missionKey: 'rodriz', isCompleted: true } });
	const report = json<PmiMissionGroup[]>(await pmiDinoz(a, b.id));
	expect(report.flatMap(group => group.missions).find(entry => entry.key === 'rodriz')).toMatchObject({
		status: 'COMPLETED',
		rewards: { nominal: expect.any(Array), received: null }
	});
	for (const group of report) {
		expect(group).toMatchObject({ npcNameKey: expect.any(String), placeId: expect.any(Number) });
		for (const item of group.missions) {
			expect(Object.keys(item).sort()).toEqual(
				item.status === 'COMPLETED'
					? ['currentStep', 'key', 'nameKey', 'rewards', 'status']
					: ['currentStep', 'key', 'nameKey', 'status']
			);
			expect(item.status).not.toBe('LOCKED');
		}
	}
	expect(await prisma.dinozMissions.count({ where: { dinozId: b.id } })).toBe(1);
});

it('serves a private global PMI for the current session and counts only its authorized detail rows', async () => {
	const a = await story(16, grotox, [access]);
	const frozen = await dinoz(a.user, PlaceEnum.DINOVILLE, []);
	const foreign = await story(16, grotox, [access]);
	await prisma.dinoz.update({ where: { id: frozen.id }, data: { state: DinozState.frozen } });
	await prisma.dinozMissions.createMany({
		data: [
			{ dinozId: frozen.id, missionKey: 'rodriz', isCompleted: true },
			{ dinozId: frozen.id, missionKey: 'ingr1', isCompleted: true },
			{ dinozId: foreign.id, missionKey: 'rodriz', isCompleted: true }
		]
	});
	expect((await pmiAccount(a)).statusCode).toBe(403);
	const guest = await server.inject({ method: 'GET', url: '/api/missions/pmi' });
	expect(guest.statusCode).toBe(401);
	expect(guest.headers['cache-control']).toBe('private, no-store');
	await take(a);
	await take(foreign);
	const response = await pmiAccount(a);
	expect(response.headers['cache-control']).toBe('private, no-store');
	const global = json<PmiMissionAccountOverview>(response);
	expect(global.dinoz.map(({ id, frozen }) => ({ id, frozen }))).toEqual([
		{ id: a.id, frozen: false },
		{ id: frozen.id, frozen: true }
	]);
	for (const row of global.dinoz) {
		expect(Object.keys(row).sort()).toEqual(['counts', 'display', 'frozen', 'id', 'name']);
		const detailResponse = await pmiDinoz(a, row.id);
		expect(detailResponse.headers['cache-control']).toBe('private, no-store');
		const detail = json<PmiMissionGroup[]>(detailResponse);
		expect(detail.some(group => group.group === 'infirmiere')).toBe(false);
		const missions = detail.flatMap(group => group.missions);
		expect(row.counts).toEqual({
			total: missions.length,
			completed: missions.filter(mission => mission.status === 'COMPLETED').length,
			inProgress: missions.filter(mission => mission.status === 'IN_PROGRESS').length,
			available: missions.filter(mission => mission.status === 'AVAILABLE').length
		});
	}
	expect(global.counts.completed).toBe(1);
	expect(global.counts.total).toBe(global.dinoz.reduce((total, row) => total + row.counts.total, 0));
	expect(json<PmiMissionAccountOverview>(await pmiAccount(foreign)).dinoz.map(row => row.id)).toEqual([foreign.id]);
	for (const id of ['-1', '1e0', '2147483648', 'unknown']) {
		expect((await api(a, 'GET', `/api/missions/dinoz/${id}/pmi`)).statusCode).toBe(400);
	}
	expect((await pmiDinoz(foreign, a.id)).statusCode).toBe(403);
});

it('preserves completed Pepper history with MONISL off and leaves account data unchanged', async () => {
	const a = await story(16, grotox, [access, DinozStatusId.PEPPER_INTRODUCED]);
	await take(a);
	const definition = getMissionDefinitionByKey('mcapt1');
	await prisma.$transaction(async tx => {
		await tx.dinozMissions.create({
			data: { dinozId: a.id, missionKey: definition.key, progression: definition.goals.length, isCompleted: true }
		});
		await applyMissionRewards(tx, { dinozId: a.id, definition, transactionalLogs: true });
		await tx.dinozMissions.create({ data: { dinozId: a.id, missionKey: 'mcapt2' } });
	});
	const account = { userId: a.user.id };
	const snapshot = () =>
		Promise.all([
			prisma.dinoz.findUniqueOrThrow({ where: { id: a.id } }),
			prisma.dinozMissions.findMany({ where: { dinozId: a.id }, orderBy: { id: 'asc' } }),
			prisma.userWallet.findMany({ where: account, orderBy: { id: 'asc' } }),
			prisma.userItems.findMany({ where: account, orderBy: { itemId: 'asc' } }),
			prisma.userIngredients.findMany({ where: account, orderBy: { ingredientId: 'asc' } }),
			prisma.userRewards.findMany({ where: account, orderBy: { rewardId: 'asc' } }),
			prisma.gameLog.count({ where: account }),
			prisma.pepperMissionReceipt.count({ where: account }),
			progress(a)
		]);
	const before = await snapshot();
	feature.monisl = false;
	const global = json<PmiMissionAccountOverview>(await pmiAccount(a));
	expect(global.counts.completed).toBe(1);
	const report = json<PmiMissionGroup[]>(await pmiDinoz(a));
	expect(report.find(group => group.group === 'capture')?.missions).toEqual([
		expect.objectContaining({
			key: 'mcapt1',
			status: 'COMPLETED',
			rewards: { nominal: [{ type: 'XP', value: 40 }], received: [{ type: 'XP', value: 40 }] }
		})
	]);
	expect(await snapshot()).toEqual(before);
});

it('adds the outpost patrol before 17, stops its expulsion after 17 and retains the ordinary encounter', async () => {
	const early = await story(16, outpost, [access]);
	const late = await story(17, outpost, [access]);
	const suspended = await story(16, outpost, [access]);
	const fight = async (a: Actor) =>
		json<FightResult>(
			await api(a, 'PUT', '/api/fight/' + a.id, {
				dinozId: a.id,
				operationId: randomUUID(),
				mode: 'ordinary',
				autoReequip: false
			})
		);
	const before = await fight(early);
	expect(before).toMatchObject({ result: false, goldEarned: 0, xpEarned: 0 });
	expect(before.history).toContainEqual(
		expect.objectContaining({
			action: 'fightText',
			text: expect.objectContaining({ text: 'npc.monislPeace.outpostWarning' })
		})
	);
	expect(before.history).toContainEqual(
		expect.objectContaining({ action: 'leave', fighter: expect.objectContaining({ id: early.id }) })
	);
	const after = await fight(late);
	expect(after.fighters.some(fighter => !fighter.attacker)).toBe(true);
	expect(after.history).not.toContainEqual(expect.objectContaining({ action: 'fightText' }));
	feature.monisl = false;
	expect((await fight(suspended)).history).not.toContainEqual(expect.objectContaining({ action: 'fightText' }));
});

const missionBase = (a: Actor) => `/api/missions/dinoz/${a.id}/mission`;
const acceptPepper = (a: Actor, key: string) => api(a, 'POST', `${missionBase(a)}/${key}/start`);
const beginPepper = (a: Actor, operationId = randomUUID()) =>
	api(a, 'POST', missionBase(a) + '/action/start', { operationId });
const finishPepper = (a: Actor, pepperStep: unknown) =>
	api(a, 'POST', missionBase(a) + '/action/complete', { trigger: 'manual', pepperStep });
const readPepperMission = (a: Actor, missionKey: string) =>
	prisma.dinozMissions.findUniqueOrThrow({ where: { missionKey_dinozId: { missionKey, dinozId: a.id } } });
const introducePepper = async (a: Actor) =>
	choose(a, await first(a, pepper), 'go', 'hi', 'euh', 'yes', 'yes2', 'ok', 'yes3');

async function completePepperAction(a: Actor) {
	const response = json<MissionInteractionStartResponse>(await beginPepper(a));
	expect(response.mode).toBe('modal');
	if (response.mode !== 'modal' || !response.pepperStep) throw Error('Missing Pepper step');
	return {
		response,
		completion: json<MissionInteractionCompleteResponse>(await finishPepper(a, response.pepperStep))
	};
}

async function winPepper(a: Actor, expected?: keyof typeof monsterByKey, count?: number, operationId = randomUUID()) {
	const response = json<MissionInteractionStartResponse>(await beginPepper(a, operationId));
	expect(response.mode).toBe('fight');
	if (response.mode !== 'fight') throw Error('Missing Pepper fight');
	expect(response.fight.result).toBe(true);
	const enemies = response.fight.fighters.filter(
		fighter => !fighter.attacker && fighter.type !== FighterType.REINFORCEMENT
	);
	expect(enemies.length).toBeGreaterThan(0);
	if (expected) expect(enemies.map(fighter => fighter.name)).toEqual(Array(count).fill(monsterByKey[expected].name));
	return response;
}

it('links all five Pepper missions through legitimate travel, real encounters, exact items and signed dialogue', async () => {
	const P = PlaceEnum;
	const a = await story(16, outpost, [access, DinozStatusId.BUOY, DinozStatusId.DINOPLAZA]);
	const other = await dinoz(a.user, outpost, [access]);
	await prisma.monislDungeonCompletion.createMany({
		data: [
			{ userId: a.user.id, dungeonId: 'mbegin', finalMapId: 'mbegin_0' },
			{ userId: a.user.id, dungeonId: 'mquetz', finalMapId: 'mquetz_0' }
		]
	});
	await prisma.userItems.createMany({
		data: [Item.DANGER_DETECTOR, Item.ZIPPO].map(itemId => ({ userId: a.user.id, itemId, quantity: 1 }))
	});
	expect((await acceptPepper(a, 'mcapt1')).statusCode).toBe(403);
	const intro = await introducePepper(a);
	expect((await choose(a, intro, 'missions')).actions).toEqual({ missionsGroup: 'capture' });
	expect((await first(other, pepper)).phaseId).toBe('begin');
	expect((await status(a)).map(x => x.statusId)).toContain(DinozStatusId.PEPPER_INTRODUCED);
	expect((await acceptPepper(a, 'mcapt5')).statusCode).toBe(403);
	json(await acceptPepper(a, 'mcapt1'));
	await move(a, P.PORT_MONSTRUEUX);
	await winPepper(a);
	await move(a, P.AVANT_POSTE_FRUTOX, grotox);
	await completePepperAction(a);
	await winPepper(a);
	await move(a, forest, ruins);
	await completePepperAction(a);
	await winPepper(a, 'mugard', 4);
	await move(a, elite);
	expect((await completePepperAction(a)).completion.rewardModal?.rewards).toEqual([{ type: 'XP', value: 40 }]);
	await move(a, palace, outpost);

	json(await acceptPepper(a, 'mcapt2'));
	await move(a, P.AVANT_POSTE_FRUTOX);
	await completePepperAction(a);
	const detector = await completePepperAction(a);
	expect(detector.response.goalType).toBe('USE_ITEM');
	json(await finishPepper(a, detector.response.pepperStep));
	await winPepper(a, 'minim2', 8);
	await completePepperAction(a);
	await completePepperAction(a);
	expect((await completePepperAction(a)).completion.rewardModal?.rewards).toEqual([{ type: 'XP', value: 50 }]);
	expect(
		await prisma.userItems.count({ where: { userId: a.user.id, itemId: { in: [Item.DANGER_DETECTOR, Item.ZIPPO] } } })
	).toBe(0);
	await move(a, outpost);

	json(await acceptPepper(a, 'mcapt3'));
	await move(a, P.PORT_MONSTRUEUX, P.GO_TO_PORT_DE_PRECHE_THROUGHT_MONSTER_ISLAND, P.FOUTAINE_DE_JOUVENCE, P.FORCEBRUT);
	expect((await readPepperMission(a, 'mcapt3')).progression).toBe(1);
	const winMouktiz = async (count: number, award: number) => {
		const where = { id: a.id };
		const { experience, level } = await prisma.dinoz.findUniqueOrThrow({
			where,
			select: { experience: true, level: true }
		});
		const expectedXp = experience >= getLevelXp(level) ? 0 : award;
		const { fight } = await winPepper(a, 'mosqui', count);
		expect(fight.xpEarned).toBe(expectedXp);
		expect((await prisma.dinoz.findUniqueOrThrow({ where, select: { experience: true } })).experience).toBe(
			experience + expectedXp
		);
		return fight;
	};
	await winMouktiz(2, 10);
	await move(a, P.PAPY_JOE, P.UNIVERSITE);
	await winMouktiz(1, 5);
	await move(a, P.COLLINES_ESCARPEES);
	await winMouktiz(2, 10);
	await move(a, P.UNIVERSITE, P.PAPY_JOE, P.FORCEBRUT, P.PLACE_DU_MARCHE);
	await winMouktiz(4, 19);
	await move(a, P.FORCEBRUT, P.FOUTAINE_DE_JOUVENCE, P.DINOVILLE, P.GO_TO_DINOPLAZA);
	const lastMouktiz = await winMouktiz(1, 5);
	expect(lastMouktiz.missionCompletion?.rewardModal?.rewards).toEqual([{ type: 'GOLD', value: 3000 }]);
	await move(a, P.GO_TO_DINOVILLE, P.FOUTAINE_DE_JOUVENCE, P.PORT_DE_PRECHE, P.GO_TO_MONSTER_ISLAND, outpost);

	json(await acceptPepper(a, 'mcapt4'));
	for (let step = 0; step < 3; step++) await completePepperAction(a);
	await move(a, P.PORT_MONSTRUEUX, P.GO_TO_PORT_DE_PRECHE_THROUGHT_MONSTER_ISLAND, P.FOUTAINE_DE_JOUVENCE, P.DINOVILLE);
	await winPepper(a, 'goupi', 1);
	await move(a, P.FOUTAINE_DE_JOUVENCE, P.PORT_DE_PRECHE, P.GO_TO_ATLANTEINES_ISLAND, P.MARAIS_COLLANT);
	await winPepper(a, 'pira', 4);
	await move(a, P.ILE_WAIKIKI, P.GO_TO_PORT_DE_PRECHE, P.GO_TO_MONSTER_ISLAND, outpost);
	expect((await completePepperAction(a)).completion.rewardModal?.rewards).toEqual([]);
	expect(await progress(a)).toMatchObject({ progression: 16 });
	await move(a, P.AVANT_POSTE_FRUTOX, grotox);
	await take(a);
	await move(a, P.AVANT_POSTE_FRUTOX, outpost, palace);
	expect((await open(a, glove)).statusCode).toBe(409);
	await go(a);
	const consent = await choose(a, await first(a, glove), 'sorry', 'sorry2');
	expect((await click(a, consent, 'gant', 'modified')).statusCode).toBe(400);
	const [confirmed, repeated] = await Promise.all([click(a, consent, 'gant'), click(a, consent, 'gant')]);
	expect(json(confirmed)).toEqual(json(repeated));
	expect(await progress(a)).toMatchObject({ progression: 18 });
	expect((await status(a)).map(x => x.statusId)).not.toContain(DinozStatusId.CATCHING_GLOVE);
	await move(a, outpost);
	json(await acceptPepper(a, 'mcapt5'));
	await completePepperAction(a);
	await move(a, palace, elite, ruins);
	const operationId = randomUUID();
	const [win, retry] = await Promise.all([winPepper(a, 'singm2', 5, operationId), beginPepper(a, operationId)]);
	expect(json(retry)).toEqual(win);
	expect(win.fight.missionCompletion?.rewardModal?.rewards).toEqual(pepperMissions[4].rewards);
	expect((await status(a)).map(x => x.statusId)).toContain(DinozStatusId.CATCHING_GLOVE);
	expect((await status(a)).map(x => x.statusId)).not.toContain(curse);
	expect((await status(other)).map(x => x.statusId)).not.toContain(DinozStatusId.CATCHING_GLOVE);
	expect(await progress(a)).toMatchObject({
		progression: 18,
		state: {
			milestones: {
				mainStoryCompletedAt: expect.any(String),
				island100CompletedAt: expect.any(String)
			}
		}
	});
	for (const definition of pepperMissions)
		expect(await readPepperMission(a, definition.key)).toMatchObject({ isCompleted: true });
	const xp = await prisma.gameLog.findMany({
		where: { dinozId: a.id, type: GameLogType.XPEarned, metadata: { path: ['source'], equals: 'mission' } },
		orderBy: { id: 'asc' },
		select: { values: true }
	});
	expect(xp.map(entry => entry.values)).toEqual([['40'], ['50'], ['100']]);
	const gold = await prisma.gameLog.findMany({
		where: { dinozId: a.id, type: GameLogType.GoldWon, metadata: { path: ['source'], equals: 'mission' } },
		select: { values: true }
	});
	expect(gold).toEqual([{ values: ['3000'] }]);
	await server.close();
	await prisma.$disconnect();
	await openServer();
	expect(json(await beginPepper(a, operationId))).toEqual(win);
});

it('rolls back mission fight writes, glove and receipt together, then applies only once on retry', async () => {
	const a = await story(18, ruins, [access, DinozStatusId.PEPPER_INTRODUCED]);
	await prisma.dinozMissions.createMany({
		data: [
			{ dinozId: a.id, missionKey: 'mcapt4', isCompleted: true },
			{ dinozId: a.id, missionKey: 'mcapt5', progression: 1 }
		]
	});
	const op = randomUUID();
	const before = await prisma.dinoz.findUniqueOrThrow({ where: { id: a.id } });
	const logs = await prisma.gameLog.count();
	const injected = vi
		.spyOn(trainingMilestone, 'recordMonislTrainingMilestoneTx')
		.mockRejectedValueOnce(new Error('Injected Pepper rollback'));
	try {
		expect((await beginPepper(a, op)).statusCode).toBe(500);
	} finally {
		injected.mockRestore();
	}
	expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: a.id } })).toEqual(before);
	expect(await prisma.gameLog.count()).toBe(logs);
	expect(await readPepperMission(a, 'mcapt5')).toMatchObject({ progression: 1, isCompleted: false });
	expect(await prisma.pepperMissionReceipt.count()).toBe(0);
	expect((await status(a)).map(x => x.statusId)).not.toContain(DinozStatusId.CATCHING_GLOVE);
	await winPepper(a, 'singm2', 5, op);
	expect(await prisma.pepperMissionReceipt.count()).toBe(1);
	const afterTraining = await progress(a);
	expect(afterTraining.kind === 'v2' && afterTraining.state.milestones.island100CompletedAt).toBeUndefined();
	await move(a, forest, grotox);
	await take(a);
	expect(await progress(a)).toMatchObject({
		progression: 18,
		state: { milestones: { mainStoryCompletedAt: expect.any(String), island100CompletedAt: expect.any(String) } }
	});
});

it('preserves training, glove and exact capture rows through a legitimate market transfer without transferring receipts or milestones', async () => {
	const a = await story(18, PlaceEnum.PLACE_DU_MARCHE, [
		access,
		DinozStatusId.PEPPER_INTRODUCED,
		DinozStatusId.CATCHING_GLOVE
	]);
	const b = await story(18, PlaceEnum.PLACE_DU_MARCHE, [access]);
	await prisma.userRewards.create({ data: { userId: a.user.id, rewardId: Reward.PMI } });
	const ordinaryMission = getMissionDefinitionByKey('rodriz');
	await prisma.$transaction(async tx => {
		await tx.dinozMissions.create({
			data: {
				dinozId: a.id,
				missionKey: ordinaryMission.key,
				progression: ordinaryMission.goals.length,
				isCompleted: true
			}
		});
		await applyMissionRewards(tx, { dinozId: a.id, definition: ordinaryMission, transactionalLogs: true });
	});
	const ordinaryMissionInPmi = async (actor: Actor) =>
		json<PmiMissionGroup[]>(await pmiDinoz(actor, a.id))
			.flatMap(group => group.missions)
			.find(mission => mission.key === ordinaryMission.key);
	expect(await ordinaryMissionInPmi(a)).toMatchObject({
		status: 'COMPLETED',
		rewards: {
			received: [
				{ type: 'GOLD', value: 5_000 },
				{ type: 'ITEM', itemKey: 'amnesic_rice', quantity: 1 }
			]
		}
	});
	const acquiredAt = new Date().toISOString();
	await prisma.userScenario.update({
		where: { scenarioKey_userId: { userId: a.user.id, scenarioKey: 'monisl' } },
		data: {
			state: {
				...scenario.initialMonislScenarioState,
				milestones: { mainStoryCompletedAt: acquiredAt, island100CompletedAt: acquiredAt }
			}
		}
	});
	const trained = await prisma.dinozMissions.create({
		data: {
			dinozId: a.id,
			missionKey: 'mcapt5',
			progression: 2,
			isCompleted: true,
			state: { pepperCompletedBy: a.user.id }
		}
	});
	const caught = await withUserGameplayTransaction(a.user.id, async tx => {
		const user = await getDinozFightDataRequest(a.id, a.user.id, tx);
		if (!user) throw Error('Missing capture fixture');
		const monsters = [monsterList[Monster.GOUPIGNON3]];
		let selected = undefined as ReturnType<typeof calculateFightVsMonsters> | undefined;
		for (let i = 0; i < 128 && !selected; i++) {
			const result = calculateFightVsMonsters(
				user.dinoz,
				user,
				PlaceEnum.PLACE_DU_MARCHE,
				monsters,
				'pepper-capture-' + i
			);
			if (result.catches.some(entry => entry.dinozId === a.id && entry.hp > 0)) selected = result;
		}
		if (!selected) throw Error('No real capture from the deterministic seeds');
		await rewardFightVsMonstersTx(tx, user.dinoz, monsters, selected, PlaceEnum.PLACE_DU_MARCHE, user, {
			disableGoldReward: true,
			disableMonsterHuntReward: true
		});
		const row = await tx.dinozCatch.findFirstOrThrow({ where: { dinozId: a.id } });
		expect(row).toMatchObject({ monsterId: Monster.GOUPIGNON3, hp: selected.catches[0].hp });
		expect(selected.steps.some(step => step.action === 'hypnotize')).toBe(true);
		return row;
	});
	const operationId = randomUUID();
	await prisma.pepperMissionReceipt.create({
		data: {
			operationId,
			userId: a.user.id,
			dinozId: a.id,
			missionId: trained.id,
			missionKey: 'mcapt5',
			progression: 1,
			action: 'fight',
			result: { fixture: 'committed' }
		}
	});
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
	const { id } = json<{ id: number }>(
		await api(a, 'PUT', '/api/market/', {
			dinozId: a.id,
			items: [],
			ingredients: [],
			total: MARKET_MIN_VALUE
		})
	);
	json(await api(b, 'POST', `/api/market/${id}/bid`, { value: Math.ceil(MARKET_MIN_VALUE / 1000) }));
	await prisma.offer.update({ where: { id }, data: { endDate: new Date(Date.now() - 1000) } });
	expect(await expireMarketOffer(id)).toBe(true);
	json(await api(b, 'POST', `/api/market/${id}/claim`));
	const purchased = { id: a.id, user: b.user };
	expect((await pmiDinoz(a)).statusCode).toBe(403);
	expect(json<PmiMissionAccountOverview>(await pmiAccount(a)).dinoz).toEqual([]);
	expect((await pmiAccount(b)).statusCode).toBe(403);
	expect((await pmiDinoz(purchased)).statusCode).toBe(403);
	await prisma.userRewards.create({ data: { userId: b.user.id, rewardId: Reward.PMI } });
	expect(await ordinaryMissionInPmi(purchased)).toMatchObject({
		status: 'COMPLETED',
		rewards: { nominal: ordinaryMission.rewards, received: null }
	});
	expect(await readPepperMission(purchased, 'mcapt5')).toEqual(trained);
	expect(await prisma.dinozCatch.findMany({ where: { dinozId: a.id } })).toEqual([caught]);
	await prisma.secret.create({ data: { key: 'itinerant', value: String(PlaceEnum.NOWHERE) } });
	const fiche = (actor: Actor) => api(actor, 'GET', `/api/dinoz/fiche/${a.id}`);
	expect(json(await fiche(purchased))).toMatchObject({
		capturedMonsters: [{ id: caught.id, hp: caught.hp, monsterId: Monster.GOUPIGNON3 }]
	});
	expect((await fiche(a)).statusCode).not.toBe(200);
	expect((await status(purchased)).map(row => row.statusId)).toContain(DinozStatusId.CATCHING_GLOVE);
	expect(await progress(a)).toMatchObject({ state: { milestones: { island100CompletedAt: acquiredAt } } });
	const buyerScenario = await progress(b);
	expect(buyerScenario.kind === 'v2' && buyerScenario.state.milestones.island100CompletedAt).toBeUndefined();
	expect((await beginPepper(a, operationId)).statusCode).toBe(409);
	expect((await beginPepper(purchased, operationId)).statusCode).toBe(409);
});

it('does not accept or advance Pepper with the global switch off', async () => {
	const a = await story(18, outpost, [access, DinozStatusId.PEPPER_INTRODUCED]);
	json(await acceptPepper(a, 'mcapt1'));
	await move(a, PlaceEnum.PORT_MONSTRUEUX);
	feature.monisl = false;
	expect((await beginPepper(a)).statusCode).toBe(409);
	expect(await readPepperMission(a, 'mcapt1')).toMatchObject({ progression: 0, isCompleted: false });
	expect(await prisma.pepperMissionReceipt.count()).toBe(0);
});
