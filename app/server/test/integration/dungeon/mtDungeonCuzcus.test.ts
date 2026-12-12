import { createHash } from 'node:crypto';

import { MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID } from '@dinorpg/core/models/dialogs/data/monislResearch.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { isMtDungeonBlockUnlocked } from '@dinorpg/core/models/dungeon/dungeon.blocks.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { applyMtDungeonCommandBatch, createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { RaceEnum } from '@dinorpg/core/models/enums/Race.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { FightOutcome, type FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { MARKET_MIN_VALUE } from '@dinorpg/core/models/market/constants.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as statuses from '../../../src/Dinoz/Controller/dinozStatus.controller.js';
import { getDinozFightDataRequest } from '../../../src/Dinoz/Controller/getDinozFight.controller.js';
import {
	mtDungeonRunData,
	prismaMtDungeonRunRepository
} from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import {
	completedCuzcusScenarios,
	loadMtDungeonProgress
} from '../../../src/Dungeon/Service/mtDungeonProgress.service.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import * as fights from '../../../src/Fight/Service/fight.service.js';
import { prisma } from '../../../src/prisma.js';
import { initialMonislScenarioState } from '../../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../../src/server.js';
import { MONSTER_FIGHT_RULES } from '../../../src/utils/fight/fight.mapper.js';
import generateFight from '../../../src/utils/fight/generateFight.js';
import getFighters from '../../../src/utils/fight/getFighters.js';
import { createXorShift32, hashStringToInt } from '../../../src/utils/prng.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz, type CreateTestDinozOptions } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const feature = vi.hoisted(() => ({ enabled: true }));
vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return feature.enabled ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const mapId = 'mcuzco_2';
const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const placeId = PlaceEnum.RUINES_DE_CUSCOUZ;
const cfg = getMtDungeonArchive().configuration(mapId);
const directions = [
	[1, 0],
	[-1, 0],
	[0, 1],
	[0, -1]
] as const;

let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	feature.enabled = true;
	await cleanDatabase();
});
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

function configuration(id: string) {
	return getMtDungeonArchive().configuration(id);
}

function scenarioPoint(index: number) {
	for (const [l, floor] of cfg.map.levels.entries()) {
		for (const { item } of floor.rooms) {
			if (item?.kind === 'IScenario' && item.value === index) return { x: item.x, y: item.y, l };
		}
	}
	throw new Error('Missing original Cuzcus scenario ' + index);
}

function flag(index: number) {
	const { x, y, l } = scenarioPoint(index);
	return getMtFlagIndex(cfg.map, l, x, y);
}

type ActorOverrides = Omit<CreateTestDinozOptions, 'userId'>;

async function createActor(powerful = true, overrides?: ActorOverrides) {
	const user = await createTestUser({ withTutorial: false });
	const leader = await createTestDinoz({
		userId: user.id,
		placeId,
		canRename: false,
		level: powerful ? 60 : 1,
		life: powerful ? 2_000 : 1,
		maxLife: powerful ? 2_000 : 100,
		nbrUpFire: powerful ? 600 : 1,
		remaining: 100,
		...overrides
	});
	const identity = { userId: user.id, leaderDinozId: leader.id };
	return { user, leader, identity };
}

type Actor = Awaited<ReturnType<typeof createActor>>;

async function fixture(powerful = true, overrides?: ActorOverrides) {
	const actor = await createActor(powerful, overrides);
	const { identity } = actor;
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, createMtDungeonSession(cfg))).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	return { ...actor, run };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function post(f: Fixture, suffix: string, payload: InjectOptions['payload'], user = f.user) {
	return server.inject({
		method: 'POST',
		url: '/api/dungeon/mt/' + f.leader.id + suffix,
		headers: { cookie: createAuthCookie(server, user) },
		payload
	});
}

function json(response: Awaited<ReturnType<typeof post>>, code = 200) {
	expect(response.statusCode, response.body).toBe(code);
	return response.json();
}

async function session(f: Actor) {
	const saved = await prismaMtDungeonRunRepository.load(f.identity);
	if (!saved) throw new Error('Missing Cuzcus run');
	return saved;
}

async function enterScenario(f: Fixture, index: number) {
	const point = scenarioPoint(index);
	const saved = await session(f);
	for (const [dx, dy] of directions) {
		const position = { x: point.x - dx, y: point.y - dy, l: point.l };
		if (!cfg.map.levels[point.l]!.table[position.x]?.[position.y]) continue;
		// Start at an archived adjacent tile. The route still validates the movement.
		await prisma.mtDungeonRun.update({
			where: { id: f.run.id },
			data: mtDungeonRunData({ ...saved, position })
		});
		const response = json(
			await post(f, '/commands', { revision: saved.revision, commands: [{ ...position, dx, dy, dl: 0 }] })
		);
		expect(response.session.pending).toEqual({ kind: 'scenario' });
		return response.session.revision as number;
	}
	throw new Error('No approach to scenario ' + index);
}

async function prepare(f: Fixture) {
	const revision = await enterScenario(f, 0);
	const prepared = json(await post(f, '/fight/prepare', { revision }));
	expect(Object.keys(prepared)).toEqual(['token']);
	return prepared as { token: string };
}

function completion(f: Actor) {
	return prisma.monislDungeonCompletion.findUnique({
		where: { userId_dungeonId: { userId: f.user.id, dungeonId: 'mcuzco' } }
	});
}

function countCurse(dinozId: number) {
	return prisma.dinozStatus.count({ where: { dinozId, statusId: curse } });
}

async function prepareCampaign(f: Actor, progression = 5) {
	await prisma.userScenario.create({
		data: { userId: f.user.id, scenarioKey: 'monisl', progression, state: initialMonislScenarioState }
	});
	await prisma.dinozStatus.create({ data: { dinozId: f.leader.id, statusId: DinozStatusId.MONISL } });
}

async function simultaneousDeathsFixture() {
	// J14-C C03 and the ECO-XP offensive Pigmou at level 45, without equipment.
	const f = await fixture(false, {
		raceId: RaceEnum.PIGMOU,
		level: 45,
		life: 174,
		maxLife: 190,
		nbrUpFire: 38,
		nbrUpWood: 10,
		nbrUpWater: 3,
		nbrUpLightning: 0,
		nbrUpAir: 5,
		remaining: 3
	});
	const skills = [
		Skill.CHARGE_CORNUE,
		Skill.COLERE,
		Skill.FORCE,
		Skill.SAUVAGERIE,
		Skill.GRIFFES_ENFLAMMEES,
		Skill.RENFORTS_KORGON,
		Skill.CARAPACE,
		Skill.SOUFFLE_ARDENT,
		Skill.BOULE_DE_FEU,
		Skill.FOCUS,
		Skill.COMBUSTION,
		Skill.ARTS_MARTIAUX,
		Skill.VIGNES,
		Skill.PAUME_CHALUMEAU,
		Skill.CELERITE,
		Skill.WAIKIKIDO,
		Skill.FURIE,
		Skill.VENGEANCE,
		Skill.COUP_DOUBLE,
		Skill.AURA_INCANDESCENTE,
		Skill.METEORES,
		Skill.SANG_CHAUD,
		Skill.SIESTE,
		Skill.CANON_A_EAU,
		Skill.PRINTEMPS_PRECOCE,
		Skill.COEUR_ARDENT,
		Skill.VIGILANCE,
		Skill.CHARGE,
		Skill.KAMIKAZE,
		Skill.BELIER,
		Skill.GEL,
		Skill.DOUCHE_ECOSSAISE,
		Skill.CHEF_DE_GUERRE,
		Skill.CHASSEUR_DE_GOUPIGNON,
		Skill.COULEE_DE_LAVE,
		Skill.CHASSEUR_DE_GEANT,
		Skill.ETAT_PRIMAL,
		Skill.CHASSEUR_DE_DRAGON,
		Skill.SELF_CONTROL,
		Skill.FOUDRE,
		Skill.BRAVE,
		Skill.TORCHE,
		Skill.ACROBATE,
		Skill.DANSE_FOUDROYANTE,
		Skill.INSTINCT_SAUVAGE
	];
	await prisma.dinozSkills.createMany({
		data: skills.map(skillId => ({ dinozId: f.leader.id, skillId, state: true }))
	});
	await prepareCampaign(f);
	return f;
}

function creditQuetzaco(f: Actor, finalMapId = 'mquetz_0') {
	return prisma.monislDungeonCompletion.create({
		data: { userId: f.user.id, dungeonId: 'mquetz', finalMapId }
	});
}

function start(f: Actor, user = f.user) {
	return server.inject({
		method: 'POST',
		url: '/api/dungeon/mt/start',
		headers: { cookie: createAuthCookie(server, user) },
		payload: { leaderDinozId: f.leader.id }
	});
}

async function atBoundary(f: Fixture, action: 'forward' | 'backward') {
	const state = await session(f);
	const currentMap = configuration(state.mapId);
	const position = action === 'forward' ? currentMap.map.exit : currentMap.map.start;
	const prepared = { ...state, position };
	const kind = action === 'forward' ? 'boundary-exit' : 'boundary-start';
	const command = [-1, 1]
		.map(dl => ({ ...position, dx: 0, dy: 0, dl }))
		.find(candidate => {
			const step = applyMtDungeonCommandBatch(currentMap, prepared, [candidate]);
			return step.ok && step.session.pending?.kind === kind;
		});
	if (!command) throw Error('Missing canonical boundary for ' + state.mapId);
	// Shorten walking in the test. Only the real command can create the pending boundary.
	await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(prepared) });
	const response = json(await post(f, '/commands', { revision: state.revision, commands: [command] }));
	expect(response.session.pending).toEqual({ kind });
	return response.session.revision as number;
}

function hindy(f: Actor, links?: { phaseId: string; id: string; sequenceProof?: string }, user = f.user) {
	const route = links ? '/links/' + links.id : '/start';
	return server.inject({
		method: 'POST',
		url: `/api/dialog/${MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID}${route}?dinozId=${f.leader.id}`,
		headers: { cookie: createAuthCookie(server, user) },
		...(links ? { payload: { phaseId: links.phaseId, sequenceProof: links.sequenceProof } } : {})
	});
}

function chooseHindy(f: Actor, phase: DialogPhaseResponse, id: string) {
	return hindy(f, {
		phaseId: phase.phaseId,
		id,
		sequenceProof: phase.links.find(link => link.id === id)?.sequenceProof
	});
}

function narrativeState(f: Actor) {
	return prisma.userScenario.findUniqueOrThrow({
		where: { scenarioKey_userId: { userId: f.user.id, scenarioKey: 'monisl' } }
	});
}

describe('Z-A Cuzcus Demyom', () => {
	it('resolves the real boss, applies individual curses and replays the same receipt after restarting the app', async () => {
		const f = await fixture();
		const ethereal = await createTestDinoz({ userId: f.user.id, placeId, level: 60, canRename: false });
		await prisma.dinoz.update({ where: { id: ethereal.id }, data: { leaderId: f.leader.id } });
		await prisma.dinozSkills.create({ data: { dinozId: ethereal.id, skillId: Skill.FORME_ETHERALE } });
		await prisma.dinozStatus.create({ data: { dinozId: f.leader.id, statusId: DinozStatusId.CATCHING_GLOVE } });
		await prisma.dinozCatch.create({ data: { dinozId: f.leader.id, hp: 10, monsterId: Monster.MINIMOUK } });
		const laterLeader = await createTestDinoz({ userId: f.user.id, placeId, canRename: false });
		const otherAccount = await createTestUser({ withTutorial: false });
		const outsider = await createTestDinoz({ userId: otherAccount.id, placeId, canRename: false });
		const prepared = await prepare(f);

		const attempt = await prisma.mtDungeonFightAttempt.findUniqueOrThrow({ where: { token: prepared.token } });
		const atBoss = await session(f);
		expect(attempt).toMatchObject({ scenarioIndex: 0, monsterKeys: ['cuzbos'] });
		expect(attempt.fightSeed).toMatch(/^[a-f0-9]{64}$/);
		expect(attempt.fightSeed).not.toBe(prepared.token);
		// Keep the survivor case reproducible while using the real settlement and engine.
		const seed = createHash('sha256').update('j15b-cuzcus-surviving-participants').digest('hex');
		const control = await prisma.mtDungeonFightAttempt.updateMany({
			where: { token: prepared.token, runId: f.run.id, status: 'PREPARED', atomicPreparationVersion: 2 },
			data: { fightSeed: seed }
		});
		expect(control.count).toBe(1);
		json(await post(f, '/fight/resolve', prepared, otherAccount), 404);

		const [first, second] = await Promise.all([
			post(f, '/fight/resolve', prepared),
			post(f, '/fight/resolve', prepared)
		]);
		const winner: FightResult = json(first);
		expect(json(second)).toEqual(winner);
		expect(winner).toMatchObject({ result: true, outcome: 'victory', goldEarned: 0 });
		const enemies = winner.fighters.filter(fighter => !fighter.attacker);
		expect(enemies).toEqual([
			expect.objectContaining({ type: FighterType.BOSS, name: 'cuzbos', display: 'singmu', size: 500, maxHp: 300 })
		]);
		expect(winner.fighters).toContainEqual(
			expect.objectContaining({ type: FighterType.REINFORCEMENT, attacker: true, startingHp: 10 })
		);
		expect(winner.history.some(step => step.action === 'skillActivate' && step.skill === Skill.CATCH)).toBe(false);
		expect(await prisma.dinozCatch.count({ where: { monsterId: 'DEMYOM_DEFENDER' } })).toBe(0);
		expect(await countCurse(f.leader.id)).toBe(1);
		expect(await countCurse(ethereal.id)).toBe(1);
		expect(winner.history.some(step => step.action === 'death' && step.fighter.type === FighterType.DINOZ)).toBe(false);
		expect(await countCurse(laterLeader.id)).toBe(0);
		expect(await countCurse(outsider.id)).toBe(0);
		expect((await session(f)).flags).toContain(flag(0));
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(1);
		expect(await completion(f)).toBeNull();
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([0]);
		await server.close();
		await prisma.$disconnect();
		server = await buildServer({ startBackgroundJobs: false });
		await server.ready();
		expect(json(await post(f, '/fight/resolve', prepared))).toEqual(winner);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(1);
		expect(await countCurse(f.leader.id)).toBe(1);
		expect(await countCurse(ethereal.id)).toBe(1);
		expect(
			await loadMtDungeonProgress({ userId: f.user.id, leaderDinozId: laterLeader.id }, 'mcuzco_0', configuration)
		).toMatchObject({ mcuzco_2: { flags: [flag(0)] } });
		expect(
			await loadMtDungeonProgress({ userId: otherAccount.id, leaderDinozId: outsider.id }, 'mcuzco_0', configuration)
		).toBeNull();

		// Model a legacy receipt whose leader's curse is missing and a stale pending boss tile.
		await prisma.dinozStatus.delete({ where: { statusId_dinozId: { statusId: curse, dinozId: f.leader.id } } });
		await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(atBoss) });
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([0]);
		expect(json(await post(f, '/fight/prepare', { revision: atBoss.revision }), 409)).toMatchObject({
			code: 'conflict'
		});
		expect(json(await post(f, '/fight/resolve', prepared))).toEqual(winner);
		expect(await countCurse(f.leader.id)).toBe(0);
		expect(await countCurse(ethereal.id)).toBe(1);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(1);
	});

	it('leaves the uncredited boss and no curse after a real defeat', async () => {
		const f = await fixture(false);
		const prepared = await prepare(f);
		const defeat = json(await post(f, '/fight/resolve', prepared));
		expect(defeat).toMatchObject({ result: false, outcome: 'defeat', goldEarned: 0, xpEarned: 0 });
		expect(await countCurse(f.leader.id)).toBe(0);
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([]);
		expect(json(await post(f, '/fight/resolve', prepared))).toEqual(defeat);
	});

	it.each([false, true])('settles a real simultaneous-death tie with an existing curse of %s', async alreadyCursed => {
		const f = await simultaneousDeathsFixture();
		const { id } = f.leader;
		const historical = alreadyCursed
			? await prisma.dinozStatus.create({ data: { dinozId: id, statusId: curse } })
			: null;
		const prepared = await prepare(f);
		const seed = createHash('sha256').update('j14c-demonstration-input:63').digest('hex');
		const control = await prisma.mtDungeonFightAttempt.updateMany({
			where: { token: prepared.token, runId: f.run.id, status: 'PREPARED', atomicPreparationVersion: 2 },
			data: { fightSeed: seed }
		});
		expect(control.count).toBe(1);
		const user = await getDinozFightDataRequest(id, f.user.id);
		if (!user) throw new Error('Missing fighter fixture');
		const motor = fights.calculateFightVsMonsters(user.dinoz, user, placeId, [bossList[Boss.DEMYOM_DEFENDER]], seed);
		expect(motor.outcome).toBe(FightOutcome.Tie);
		expect(motor.attackers).toEqual([
			expect.objectContaining({ dinozId: id, hpLost: f.leader.life, statusGained: [] })
		]);
		const deathIndex = motor.steps.findLastIndex(step => step.action === 'death');
		expect(deathIndex).toBeGreaterThan(0);
		expect(motor.steps.slice(deathIndex - 1, deathIndex + 1)).toMatchObject([
			{ action: 'death', fighter: { name: 'cuzbos', type: FighterType.BOSS } },
			{ action: 'death', fighter: { id, type: FighterType.DINOZ } }
		]);
		const wallet = () => prisma.userWallet.findMany({ where: { userId: f.user.id }, orderBy: { type: 'asc' } });
		const userItems = () => prisma.userItems.findMany({ where: { userId: f.user.id }, orderBy: { itemId: 'asc' } });
		const before = { wallet: await wallet(), items: await userItems(), narrative: await narrativeState(f) };
		const [first, repeated] = await Promise.all([
			post(f, '/fight/resolve', prepared),
			post(f, '/fight/resolve', prepared)
		]);
		const result: FightResult = json(first);
		expect(json(repeated)).toEqual(result);
		expect(result).toMatchObject({ result: false, outcome: 'tie', goldEarned: 0, xpEarned: 0 });
		expect(result.history).toEqual(JSON.parse(JSON.stringify(motor.steps)));
		expect(result.history.some(step => step.action === 'cursed')).toBe(false);
		const receipts = () => prisma.mtDungeonFightReceipt.findMany({ where: { userId: f.user.id } });
		const stored = await receipts();
		expect(stored).toEqual([expect.objectContaining({ token: prepared.token, result })]);
		const current = () => prisma.dinoz.findUniqueOrThrow({ where: { id } });
		const curseRow = () =>
			prisma.dinozStatus.findUnique({ where: { statusId_dinozId: { statusId: curse, dinozId: id } } });
		expect(await current()).toMatchObject({ life: 0, fight: false, experience: f.leader.experience, remaining: 3 });
		expect(await curseRow()).toEqual(historical);
		expect(await wallet()).toEqual(before.wallet);
		expect(await userItems()).toEqual(before.items);
		expect(await narrativeState(f)).toEqual(before.narrative);
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([]);
		expect(await completion(f)).toBeNull();
		expect(await prismaMtDungeonRunRepository.load(f.identity)).toBeNull();
		await server.close();
		await prisma.$disconnect();
		server = await buildServer({ startBackgroundJobs: false });
		await server.ready();
		expect(json(await post(f, '/fight/resolve', prepared))).toEqual(result);
		expect(await curseRow()).toEqual(historical);
		const resurrection = await server.inject({
			method: 'PUT',
			url: '/api/dinoz/resurrect/' + id,
			headers: { cookie: createAuthCookie(server, f.user) }
		});
		expect(resurrection.statusCode, resurrection.body).toBe(200);
		const revived = await current();
		expect(revived.life).toBe(1);
		expect(json(await post(f, '/fight/resolve', prepared))).toEqual(result);
		expect(await current()).toEqual(revived);
		expect(await curseRow()).toEqual(historical);
		expect(await receipts()).toEqual(stored);
	});

	it('leaves the uncredited boss and no curse after the real engine times out', async () => {
		const f = await fixture(false, { life: 100 });
		const prepared = await prepare(f);
		const calculate = fights.calculateFightVsMonsters;
		const timed = vi
			.spyOn(fights, 'calculateFightVsMonsters')
			.mockImplementationOnce((team, user, place, monsters, seed) =>
				calculate(team, user, place, monsters, seed, undefined, { timeout: 0.1 })
			);
		try {
			const result: FightResult = json(await post(f, '/fight/resolve', prepared));
			expect(result).toMatchObject({ result: false, outcome: 'timeout', goldEarned: 0, xpEarned: 0 });
			expect(result.history.some(step => step.action === 'timeOut')).toBe(true);
			expect(await countCurse(f.leader.id)).toBe(0);
			expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([]);
			expect(await completion(f)).toBeNull();
			expect(json(await post(f, '/fight/resolve', prepared))).toEqual(result);
			expect(timed).toHaveBeenCalledTimes(1);
		} finally {
			timed.mockRestore();
		}
	});

	it('allows a real death and resurrection and preserves a curse acquired before the defeat', async () => {
		const f = await fixture(false);
		await statuses.addStatusToDinoz(f.leader.id, curse);
		expect(json(await post(f, '/fight/resolve', await prepare(f)))).toMatchObject({ result: false });
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toMatchObject({ life: 0 });
		expect(await countCurse(f.leader.id)).toBe(1);
		const resurrected = await server.inject({
			method: 'PUT',
			url: '/api/dinoz/resurrect/' + f.leader.id,
			headers: { cookie: createAuthCookie(server, f.user) }
		});
		expect(resurrected.statusCode, resurrected.body).toBe(200);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toMatchObject({ life: 1 });
		expect(await countCurse(f.leader.id)).toBe(1);
	});

	it.each(['leader', 'follower'] as const)(
		'curses all participants when the %s dies and a follower flees',
		async role => {
			const f = await fixture();
			const follower = () => createTestDinoz({ userId: f.user.id, placeId, level: 60, canRename: false });
			const supporter = await follower();
			const escaped = await follower();
			await prisma.dinoz.update({
				where: { id: supporter.id },
				data: { leaderId: f.leader.id, life: 2_000, maxLife: 2_000, nbrUpFire: 600 }
			});
			await prisma.dinoz.update({ where: { id: escaped.id }, data: { leaderId: f.leader.id } });
			const defeated = role === 'leader' ? f.leader : supporter;
			const prepared = await prepare(f);
			vi.spyOn(fights, 'calculateFightVsMonsters').mockImplementationOnce((team, user, place, monsters, seed) => {
				if (!seed || !monsters) throw new Error('Missing canonical Demyom fight input');
				const rng = createXorShift32(hashStringToInt(seed));
				const fighters = getFighters(
					{ dinozList: team, monsterList: [] },
					{ dinozList: [], monsterList: monsters },
					place,
					rng,
					true
				);
				// Stage one casualty and give the other follower a deterministic first-turn retreat.
				// The engine emits the leave step and resolves the real Demyom encounter.
				fighters.find(fighter => fighter.id === defeated.id)!.hp = 0;
				for (const fighter of fighters) fighter.time = Math.max(fighter.time, 1);
				const runner = fighters.find(fighter => fighter.id === escaped.id)!;
				runner.time = 0;
				runner.skills.push({ ...skillList[Skill.M_INSTANT_FLEE] });
				return generateFight(
					{
						seed,
						place,
						fighters,
						initialDinozList: team,
						rules: MONSTER_FIGHT_RULES,
						attackerHasCook: user.cooker,
						defenderHasCook: false
					},
					place,
					rng
				);
			});
			const result: FightResult = json(await post(f, '/fight/resolve', prepared));
			expect(result).toMatchObject({ result: true, outcome: 'victory' });
			const participants = [f.leader.id, supporter.id, escaped.id];
			expect(
				result.fighters
					.filter(fighter => fighter.type === FighterType.DINOZ)
					.map(fighter => fighter.id)
					.sort()
			).toEqual([...participants].sort());
			expect(result.history).toContainEqual(
				expect.objectContaining({ action: 'death', fighter: expect.objectContaining({ id: defeated.id }) })
			);
			expect(result.history).toContainEqual(
				expect.objectContaining({ action: 'leave', fighter: expect.objectContaining({ id: escaped.id }) })
			);
			for (const id of participants) expect(await countCurse(id)).toBe(1);
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: defeated.id } })).toMatchObject({
				life: 0,
				leaderId: null
			});
			if (role === 'leader') expect(await prismaMtDungeonRunRepository.load(f.identity)).toBeNull();
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: escaped.id } })).toMatchObject({ life: escaped.life });
			const resurrection = await server.inject({
				method: 'PUT',
				url: '/api/dinoz/resurrect/' + defeated.id,
				headers: { cookie: createAuthCookie(server, f.user) }
			});
			expect(resurrection.statusCode, resurrection.body).toBe(200);
			expect(await countCurse(defeated.id)).toBe(1);
			expect(json(await post(f, '/fight/resolve', prepared))).toEqual(result);
		}
	);

	it('refuses to confirm victory when one participant has no persisted curse and rolls back the entire attempt', async () => {
		const f = await fixture();
		const follower = await createTestDinoz({ userId: f.user.id, placeId, level: 60, canRename: false });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: f.leader.id } });
		const prepared = await prepare(f);
		const party = () =>
			prisma.dinoz.findMany({ where: { id: { in: [f.leader.id, follower.id] } }, orderBy: { id: 'asc' } });
		const before = { party: await party(), session: await session(f), logs: await prisma.gameLog.count() };
		const add = statuses.addStatusToDinoz;
		const injection = vi.spyOn(statuses, 'addStatusToDinoz').mockImplementation(async (id, status, db) => {
			if (id !== follower.id || status !== curse) await add(id, status, db);
		});
		try {
			expect(json(await post(f, '/fight/resolve', prepared), 409)).toMatchObject({ code: 'review-required' });
			expect(injection).toHaveBeenCalledWith(follower.id, curse, expect.anything());
		} finally {
			injection.mockRestore();
		}
		expect(await party()).toEqual(before.party);
		expect(await session(f)).toEqual(before.session);
		expect(await prisma.gameLog.count()).toBe(before.logs);
		expect(await countCurse(f.leader.id)).toBe(0);
		expect(await countCurse(follower.id)).toBe(0);
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([]);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(0);
		expect(await prisma.mtDungeonFightAttempt.findUnique({ where: { token: prepared.token } })).toMatchObject({
			status: 'PREPARED'
		});
		expect(json(await post(f, '/fight/resolve', prepared))).toMatchObject({ result: true });
		expect(await countCurse(f.leader.id)).toBe(1);
		expect(await countCurse(follower.id)).toBe(1);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(1);
	});

	it('rolls back the fight and curse written before failure, then resolves the original attempt once', async () => {
		const f = await fixture();
		const prepared = await prepare(f);
		const before = await session(f);
		const beforeDinoz = await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } });
		const add = statuses.addStatusToDinoz;
		const injection = vi.spyOn(statuses, 'addStatusToDinoz').mockImplementationOnce(async (dinozId, statusId, db) => {
			expect(statusId).toBe(curse);
			await add(dinozId, statusId, db);
			throw new Error('Z-A injected failure after curse write');
		});
		json(await post(f, '/fight/resolve', prepared), 500);
		expect(injection).toHaveBeenCalledTimes(1);
		injection.mockRestore();
		expect(await countCurse(f.leader.id)).toBe(0);
		expect(await session(f)).toEqual(before);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toEqual(beforeDinoz);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(0);
		expect(await prisma.mtDungeonFightAttempt.findUnique({ where: { token: prepared.token } })).toMatchObject({
			status: 'PREPARED'
		});
		expect(json(await post(f, '/fight/resolve', prepared))).toMatchObject({ result: true });
		expect(await countCurse(f.leader.id)).toBe(1);
	});
});

describe('Z-B Cuzcus final passage', () => {
	it('links the real entry and three maps to Demyom, the tablet, the exit and signed stage-five Hindy', async () => {
		const actor = await createActor();
		await prepareCampaign(actor);
		await creditQuetzaco(actor);
		const story = await narrativeState(actor);
		expect(json(await start(actor), 201)).toMatchObject({ mapId: 'mcuzco_0' });
		const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: actor.identity });
		const f = { ...actor, run };
		for (const [action, mapId] of [
			['forward', 'mcuzco_1'],
			['backward', 'mcuzco_0'],
			['forward', 'mcuzco_1'],
			['forward', 'mcuzco_2']
		] as const) {
			const revision = await atBoundary(f, action);
			expect(json(await post(f, '/transition', { revision, action }))).toMatchObject({ mapId });
		}
		expect(Object.keys((await session(f)).stageStates)).toEqual(expect.arrayContaining(['mcuzco_0', 'mcuzco_1']));
		expect((await hindy(f)).statusCode).toBe(409);
		expect(json(await post(f, '/fight/resolve', await prepare(f)))).toMatchObject({ result: true });
		expect(isMtDungeonBlockUnlocked(cfg.blockRules, 2, (await session(f)).flags)).toBe(false);
		expect(await completion(f)).toBeNull();
		expect((await hindy(f)).statusCode).toBe(409);
		// Test-only refill of the ordinary fight action before additional movement.
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { fight: true } });
		for (const index of [1, 2]) {
			const revision = await enterScenario(f, index);
			const interaction = json(await post(f, '/scenario/resolve', { revision, lang: 'es' }));
			expect(interaction.reward).toEqual({ type: 'none' });
			expect((await session(f)).flags).toContain(flag(index));
		}
		expect(await prisma.monislDungeonChestClaim.count({ where: { userId: f.user.id } })).toBe(0);
		expect(await prisma.userItems.count({ where: { userId: f.user.id } })).toBe(0);
		expect(await completion(f)).toBeNull();
		expect((await hindy(f)).statusCode).toBe(409);
		const walletBefore = await prisma.userWallet.findMany({ where: { userId: f.user.id }, orderBy: { type: 'asc' } });
		const revision = await atBoundary(f, 'forward');
		expect(json(await post(f, '/world/exit', { revision }))).toMatchObject({
			kind: 'complete',
			placeId
		});
		const completed = await completion(f);
		expect(completed).toMatchObject({ finalMapId: mapId });
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([0, 1, 2]);
		expect(await countCurse(f.leader.id)).toBe(1);
		expect(await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } })).toBeNull();
		expect(await prisma.dinoz.findUnique({ where: { id: f.leader.id } })).toMatchObject({ placeId });

		let phase: DialogPhaseResponse = json(await hindy(f));
		expect(phase).toMatchObject({ phaseId: 'cuzcusTreasure', pnj: { gfx: 'indiana', image: true } });
		for (const [choice, next] of [
			['tres', 'cuzcusEngraving'],
			['money', 'cuzcusRoyalFamilies'],
			['money2', 'cuzcusTabletValue'],
			['maudit', 'cuzcusCurse']
		] as const) {
			expect(phase.links.map(link => link.id)).toEqual([choice]);
			phase = json(await chooseHindy(f, phase, choice));
			expect(phase).toMatchObject({ phaseId: next, text: 'npc.monislResearch.' + next, actions: {} });
		}
		const expected = { phaseId: 'cuzcusBorder', links: [], actions: {} };
		const [first, repeated] = await Promise.all([chooseHindy(f, phase, 'search'), chooseHindy(f, phase, 'search')]);
		expect(json(first)).toMatchObject(expected);
		expect(json(repeated)).toMatchObject(expected);
		await server.close();
		await prisma.$disconnect();
		server = await buildServer({ startBackgroundJobs: false });
		await server.ready();
		expect(json(await chooseHindy(f, phase, 'search'))).toMatchObject(expected);
		expect(json(await hindy(f))).toMatchObject({ phaseId: 'cuzcusTreasure' });
		expect(await narrativeState(f)).toEqual(story);
		expect(await completion(f)).toEqual(completed);
		expect(await prisma.userWallet.findMany({ where: { userId: f.user.id }, orderBy: { type: 'asc' } })).toEqual(
			walletBefore
		);

		// Move the finished expedition fixture to the market and use its real publication route.
		await prisma.dinoz.update({ where: { id: f.leader.id }, data: { placeId: PlaceEnum.PLACE_DU_MARCHE } });
		const response = await server.inject({
			method: 'PUT',
			url: '/api/market/',
			headers: { cookie: createAuthCookie(server, f.user) },
			payload: { dinozId: f.leader.id, total: MARKET_MIN_VALUE, items: [], ingredients: [] }
		});
		expect(json(response, 409)).toMatchObject({ code: 'demyomRestriction.sell' });
		expect(await prisma.offer.count({ where: { dinozId: f.leader.id } })).toBe(0);
		expect(await countCurse(f.leader.id)).toBe(1);
		expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toMatchObject({ userId: f.user.id });
		expect(await completedCuzcusScenarios(prisma, f.user.id)).toEqual([0, 1, 2]);
	});

	it('requires an eligible party, stage five or later and credible Quetzaco completion to enter', async () => {
		const a = await createActor();
		await prepareCampaign(a);
		const b = await createActor();
		await prepareCampaign(b, 4);
		await creditQuetzaco(b);
		expect(json(await start(a), 403)).toMatchObject({ code: 'condition-not-met' });
		expect(json(await start(b), 403)).toMatchObject({ code: 'condition-not-met' });
		expect((await start(a, b.user)).statusCode).toBe(403);
		await creditQuetzaco(a, 'mquetz_1');
		expect(json(await start(a), 403)).toMatchObject({ code: 'condition-not-met' });
		await prisma.monislDungeonCompletion.updateMany({
			where: { userId: a.user.id, dungeonId: 'mquetz' },
			data: { finalMapId: 'mquetz_0' }
		});
		const follower = await createTestDinoz({ userId: a.user.id, placeId, canRename: false });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: a.leader.id } });
		expect(json(await start(a), 403)).toMatchObject({ code: 'condition-not-met' });
		await prisma.dinozStatus.create({ data: { dinozId: follower.id, statusId: DinozStatusId.MONISL } });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { fight: false } });
		expect(json(await start(a), 403)).toMatchObject({ code: 'group-unavailable' });
		await prisma.dinoz.update({
			where: { id: follower.id },
			data: { fight: true, placeId: PlaceEnum.FORET_KAZE_KAMI }
		});
		expect(json(await start(a), 403)).toMatchObject({ code: 'group-not-at-entrance' });
		await prisma.dinoz.update({ where: { id: follower.id }, data: { placeId } });
		feature.enabled = false;
		expect(json(await start(a), 403)).toMatchObject({ code: 'monisl-disabled' });
		expect(await prisma.mtDungeonRun.count()).toBe(0);
		feature.enabled = true;
		expect(json(await start(a), 201)).toMatchObject({ mapId: 'mcuzco_0' });
	});

	it('rechecks account completion, Dinoz eligibility and the signed Hindy sequence on every request', async () => {
		const a = await createActor();
		const b = await createActor();
		await prepareCampaign(a);
		await prepareCampaign(b);
		expect((await hindy(a)).statusCode).toBe(409);
		await prisma.monislDungeonCompletion.createMany({
			data: [a, b].map(f => ({ userId: f.user.id, dungeonId: 'mcuzco', finalMapId: mapId }))
		});
		const before = await narrativeState(a);
		const begin: DialogPhaseResponse = json(await hindy(a));
		const proof = begin.links[0]?.sequenceProof;
		expect(begin.links[0]?.id).toBe('tres');
		expect(proof).toBeTruthy();
		expect(
			(await hindy(b, { phaseId: begin.phaseId, id: 'tres', sequenceProof: proof })).statusCode
		).toBeGreaterThanOrEqual(400);
		expect(
			(await hindy(a, { phaseId: 'cuzcusCurse', id: 'search', sequenceProof: proof })).statusCode
		).toBeGreaterThanOrEqual(400);
		await prisma.dinozStatus.deleteMany({ where: { dinozId: a.leader.id, statusId: DinozStatusId.MONISL } });
		expect((await chooseHindy(a, begin, 'tres')).statusCode).toBe(409);
		await prisma.dinozStatus.create({ data: { dinozId: a.leader.id, statusId: DinozStatusId.MONISL } });
		await prisma.dinoz.update({ where: { id: a.leader.id }, data: { placeId: PlaceEnum.FORET_KAZE_KAMI } });
		expect((await chooseHindy(a, begin, 'tres')).statusCode).toBe(409);
		await prisma.dinoz.update({ where: { id: a.leader.id }, data: { placeId } });
		feature.enabled = false;
		expect((await chooseHindy(a, begin, 'tres')).statusCode).toBe(409);
		feature.enabled = true;
		expect(json(await chooseHindy(a, begin, 'tres'))).toMatchObject({ phaseId: 'cuzcusEngraving' });
		expect(await narrativeState(a)).toEqual(before);
		await prisma.userScenario.updateMany({ where: { userId: a.user.id }, data: { progression: 6 } });
		expect((await hindy(a)).statusCode).toBe(409);
		expect((await chooseHindy(a, begin, 'tres')).statusCode).toBe(409);
		expect((await narrativeState(b)).progression).toBe(5);
	});
});
