import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { effectiveMtDungeonScenarioIcons } from '@dinorpg/core/models/dungeon/dungeon.blocks.js';
import { decideMtDungeonMove, type MtDirection } from '@dinorpg/core/models/dungeon/dungeon.exploration.js';
import { isActiveMtHealZone } from '@dinorpg/core/models/dungeon/dungeon.healZone.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import type { MtDungeonSession, MtSessionConfiguration } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { DungeonCommand, DungeonPoint } from '@dinorpg/core/models/dungeon/dungeon.types.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Stat } from '@dinorpg/core/models/enums/SkillStat.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { MBEGIN_STAGE } from '@dinorpg/core/models/scenarios/data/mbeginScenario.js';
import { getEffectiveArmor } from '@dinorpg/core/models/skills/getSpecialStats.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { getLevelXp } from '@dinorpg/core/utils/dinozUtils.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { prismaMtDungeonRunRepository } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { prisma } from '../../../src/prisma.js';
import { initialMonislScenarioState } from '../../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../../src/server.js';
import { generateSyntheticProfiles } from '../../../tools/sim/syntheticProfiles.js';
import { createAuthCookie } from '../../helpers/auth.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

vi.mock(import('../../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: { ...config, world: { ...config.world, activeFeatures: [...config.world.activeFeatures, 'monisl'] } }
	};
});

const archive = getMtDungeonArchive();
const irma = itemList[Item.POTION_IRMA].itemId;
const directions: readonly MtDirection[] = ['north', 'south', 'west', 'east', 'up', 'down'];
const dungeons = [
	{
		id: 'mbegin',
		entrance: PlaceEnum.PORT_MONSTRUEUX,
		exit: PlaceEnum.AVANT_POSTE_FRUTOX,
		deposits: 4,
		chests: 0,
		min: 20_000,
		max: 30_000
	},
	{
		id: 'mquetz',
		entrance: PlaceEnum.FORET_KAZE_KAMI,
		exit: PlaceEnum.RUINES_DE_CUSCOUZ,
		deposits: 9,
		chests: 2,
		min: 50_000,
		max: 70_000
	},
	{
		id: 'mcuzco',
		entrance: PlaceEnum.RUINES_DE_CUSCOUZ,
		exit: PlaceEnum.RUINES_DE_CUSCOUZ,
		deposits: 38,
		chests: 2,
		min: 280_000,
		max: 320_000
	}
] as const;
type Dungeon = (typeof dungeons)[number];
type User = Awaited<ReturnType<typeof createTestUser>>;
type Party = { user: User; leaderDinozId: number; memberIds: number[] };
type BoundaryPlan = 'explore' | 'start' | 'exit' | 'heal';
type RouteStep = { command: DungeonCommand; flush: boolean };
type Candidate = { point: DungeonPoint; path: RouteStep[]; cost: number; keys: boolean[] };
type Journey = {
	moves: number;
	floors: Set<string>;
	stairs: { up: number; down: number };
	guardians: number;
	scenarios: Record<string, string>;
	forward: number;
	backward: number;
	irmaUsed: number;
	gold: number;
	reconnected: boolean;
	receiptReplayed: boolean;
	keyDoors: Set<string>;
	threats: string[][];
	hitPoints: number[][];
	rationsEquipped: number;
	heals: { zones: string[]; items: number };
	evacuations: number;
	defeats: number;
};

class EvacuatedDuringFight extends Error {}
let server: FastifyInstance;
async function openApp() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}

beforeAll(openApp);
beforeEach(cleanDatabase);
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

function key({ x, y, l }: DungeonPoint) {
	return `${l}:${x}:${y}`;
}

/** Plans commands only. Even forced interactions resolve through the normal API. */
function nextPath(
	cfg: MtSessionConfiguration,
	run: MtDungeonSession,
	goal: BoundaryPlan,
	seekGold: boolean
): RouteStep[] | undefined {
	const flags = new Set(run.flags);
	const icons = effectiveMtDungeonScenarioIcons(cfg.scenarioIcons, cfg.blockRules, run.flags);
	const wanted = new Set<number>();
	if (goal === 'explore' && ['mbegin_0', 'mquetz_0', 'mcuzco_2'].includes(cfg.mapId)) {
		for (const [level, floor] of cfg.map.levels.entries()) {
			for (const { item } of floor.rooms) {
				if (
					item?.kind !== 'IScenario' ||
					(cfg.mapId === 'mquetz_0' && cfg.scenarioIcons?.[item.value]?.kind === 'DIBlock')
				)
					continue;
				const target = getMtFlagIndex(cfg.map, level, item.x, item.y);
				if (!flags.has(target)) wanted.add(target);
			}
		}
	}
	const searchKey = (point: DungeonPoint, keys: readonly boolean[]) =>
		key(point) + '/' + keys.flatMap((owned, index) => (owned ? [index] : [])).join(',');
	const queue: Candidate[] = [{ point: run.position, path: [], cost: 0, keys: [...run.keys] }];
	const distances = new Map([[searchKey(run.position, run.keys), 0]]);
	let narrative: Candidate | undefined;
	let boundary: Candidate | undefined;
	let gold: Candidate | undefined;
	let nextKey: Candidate | undefined;
	let heal: Candidate | undefined;
	const best = (previous: Candidate | undefined, candidate: Candidate) =>
		previous && previous.cost <= candidate.cost ? previous : candidate;
	while (queue.length) {
		queue.sort((a, b) => b.cost - a.cost);
		const { point, path, cost, keys } = queue.pop()!;
		if (distances.get(searchKey(point, keys)) !== cost) continue;
		const preferred = goal === 'heal' ? heal : wanted.size ? narrative : seekGold ? gold : boundary;
		if (preferred && preferred.cost <= cost) break;
		for (const direction of directions) {
			const decision = decideMtDungeonMove({
				map: cfg.map,
				scenarioIcons: icons,
				direction,
				tower: cfg.tower,
				state: { position: point, flags, keys, locked: false, fog: null }
			});
			if (decision.kind === 'blocked' || !decision.moved) continue;
			const command = decision.command;
			const route = [...path, { command, flush: decision.sendNow }];
			const guardian = decision.events.some(event => event.kind === 'guardian');
			if (guardian && goal === 'heal') continue;
			const stepCost = cost + 1 + (guardian ? 60 : 0);
			const candidate = { point: decision.position, path: route, cost: stepCost, keys: [...keys] };
			const start = command.dl !== 0 && key(point) === key(cfg.map.start);
			const exit = command.dl !== 0 && key(point) === key(cfg.map.exit);
			if (start || exit) {
				if ((goal === 'start' && start) || (goal !== 'start' && exit)) boundary = best(boundary, candidate);
				continue;
			}
			for (const event of decision.events) {
				if (event.kind !== 'pickup') continue;
				const { kind, x, y } = event.item;
				if (kind === 'IHeal' && !flags.has(getMtFlagIndex(cfg.map, point.l, x, y))) heal = best(heal, candidate);
				if (kind === 'IKey' && !candidate.keys[event.item.value]) {
					candidate.keys[event.item.value] = true;
					nextKey = best(nextKey, candidate);
				}
				if (kind === 'IGold' && seekGold) gold = best(gold, candidate);
				if (kind === 'IScenario' && wanted.has(getMtFlagIndex(cfg.map, point.l, x, y)))
					narrative = best(narrative, candidate);
			}
			const id = searchKey(decision.position, candidate.keys);
			if ((distances.get(id) ?? Infinity) > stepCost) {
				distances.set(id, stepCost);
				queue.push(candidate);
			}
		}
	}
	if (goal === 'heal') return heal?.path;
	const next = wanted.size ? (narrative ?? nextKey) : (gold ?? boundary ?? nextKey);
	if (!next) throw new Error(`No ${goal} route from ${cfg.mapId} ${key(run.position)} (${wanted.size} events left)`);
	return next.path;
}

function api(party: Party, method: 'GET' | 'POST', suffix: string, payload?: Record<string, unknown>) {
	const target = suffix === '/start' ? suffix : `/${party.leaderDinozId}${suffix}`;
	return server.inject({
		method,
		url: '/api/dungeon/mt' + target,
		headers: { cookie: createAuthCookie(server, party.user) },
		payload
	});
}

async function call<T>(
	party: Party,
	method: 'GET' | 'POST',
	suffix: string,
	payload?: Record<string, unknown>,
	code = 200
): Promise<T> {
	const response = await api(party, method, suffix, payload);
	expect(response.statusCode, `${suffix}: ${response.body}`).toBe(code);
	return response.json<T>();
}

async function load(party: Party) {
	const run = await prismaMtDungeonRunRepository.load({ userId: party.user.id, leaderDinozId: party.leaderDinozId });
	if (!run) throw new Error('No active expedition');
	return run;
}

async function saveEvidence(name: string, data: unknown) {
	const directory = process.env.J75_EVIDENCE;
	if (directory) await writeFile(join(directory, name + '.json'), JSON.stringify(data, null, 2));
}

async function train(user: User, dinozId: number, level: number) {
	const headers = { cookie: createAuthCookie(server, user) };
	const score = ({ skillId }: { skillId: number }) => {
		const skill = skillList[skillId as keyof typeof skillList];
		const effects = skill?.effects ?? {};
		const maxHp = effects[Stat.MAX_HP];
		const armor = effects[Stat.ARMOR];
		return (
			(maxHp && 'value' in maxHp ? (maxHp.value ?? 0) : 0) +
			(armor && 'value' in armor ? (armor.value ?? 0) : 0) * 250 +
			(skill?.probability ? 10 + skill.probability : 0)
		);
	};
	while (level < 50) {
		const offered = await server.inject({ method: 'GET', url: `/api/level/learnableskills/${dinozId}/1`, headers });
		expect(offered.statusCode, offered.body).toBe(200);
		const { learnableSkills, unlockableSkills } = offered.json<{
			learnableSkills: { skillId: number }[];
			unlockableSkills: { skillId: number }[];
		}>();
		const choice = learnableSkills
			.filter(skill => skill.skillId !== Skill.BRAVE)
			.sort((a, b) => score(b) - score(a) || a.skillId - b.skillId)[0];
		const skillIdList = choice ? [choice.skillId] : unlockableSkills.map(skill => skill.skillId);
		const learned = await server.inject({
			method: 'POST',
			url: `/api/level/learnskill/${dinozId}`,
			headers,
			payload: { skillIdList, tryNumber: 1 }
		});
		expect(learned.statusCode, learned.body).toBe(200);
		level++;
	}
	const trained = await prisma.dinoz.findUniqueOrThrow({ where: { id: dinozId } });
	// Set the legitimately earned maximum as starting health before entry.
	await prisma.dinoz.update({ where: { id: dinozId }, data: { life: trained.maxLife } });
}

async function setupParty(user: User, dungeon: Dungeon): Promise<Party> {
	const profiles = generateSyntheticProfiles();
	const composition = ['P4', 'P3', 'P2'];
	const party: Party = { user, leaderDinozId: 0, memberIds: [] };
	for (const profileId of composition) {
		const member = profiles.find(profile => profile.id === profileId)!.members[0]!;
		const { fire, wood, water, lightning, air } = member.elements;
		const experience = Array.from({ length: 50 - member.level }, (_, i) => getLevelXp(member.level + i)).reduce(
			(total, xp) => total + xp,
			0
		);
		const dinoz = await createTestDinoz({
			userId: user.id,
			raceId: member.raceId,
			display: member.display,
			level: member.level,
			life: member.currentLife,
			maxLife: member.maxLife,
			canRename: false,
			placeId: dungeon.entrance,
			nbrUpFire: fire,
			nbrUpWood: wood,
			nbrUpWater: water,
			nbrUpLightning: lightning,
			nbrUpAir: air,
			experience,
			seed: `55555555-5555-4555-8555-00000000000${composition.indexOf(profileId) + 1}`
		});
		if (party.leaderDinozId === 0) party.leaderDinozId = dinoz.id;
		party.memberIds.push(dinoz.id);
		await prisma.dinozSkills.createMany({ data: member.skillIds.map(skillId => ({ dinozId: dinoz.id, skillId })) });
		await prisma.dinozStatus.create({ data: { dinozId: dinoz.id, statusId: DinozStatusId.MONISL } });
		await train(user, dinoz.id, dinoz.level);
	}
	await restorePartyMembership(party);
	return party;
}

async function prepareAccount(dungeon: Dungeon) {
	const user = await createTestUser({ withTutorial: false });
	await prisma.ranking.update({ where: { userId: user.id }, data: { dinozCount: 3 } });
	const party = await setupParty(user, dungeon);
	const start = new Date('2026-06-01T12:00:00.000Z').toISOString();
	const later = new Date('2026-06-01T14:01:00.000Z').toISOString();
	const done = new Date('2026-06-01T15:02:00.000Z').toISOString();
	await prisma.userScenario.createMany({
		data: [
			{ userId: user.id, scenarioKey: 'mbegin', progression: MBEGIN_STAGE.COMPLETED },
			{
				userId: user.id,
				scenarioKey: 'monisl',
				progression: 5,
				state: {
					...initialMonislScenarioState,
					account: { searchStartedAt: start, hotpanConsumedAt: start, mgard1: true, mgard2: true },
					mbegin: {
						startedAt: start,
						waitTwoHoursStartedAt: start,
						waitOneHourStartedAt: later,
						completedAt: done,
						xpRecipientDinozId: party.leaderDinozId,
						xpAwardedAt: done
					}
				}
			}
		]
	});
	if (dungeon.id === 'mcuzco') {
		await prisma.monislDungeonCompletion.create({
			data: { userId: user.id, dungeonId: 'mquetz', finalMapId: 'mquetz_0' }
		});
	}
	await prisma.userItems.createMany({
		data: [
			{ userId: user.id, itemId: irma, quantity: 450 },
			{ userId: user.id, itemId: Item.FIGHT_RATION, quantity: 100 },
			{ userId: user.id, itemId: Item.SURVIVING_RATION, quantity: 100 },
			{ userId: user.id, itemId: Item.HOT_BREAD, quantity: 80 },
			{ userId: user.id, itemId: Item.POTION_ANGEL, quantity: 20 }
		]
	});
	return party;
}

function livingParty(party: Party) {
	return prisma.dinoz.findMany({
		where: {
			userId: party.user.id,
			life: { gt: 0 },
			OR: [{ id: party.leaderDinozId }, { leaderId: party.leaderDinozId }]
		},
		select: { id: true, life: true, maxLife: true, items: { select: { itemId: true } } }
	});
}

async function healIfAllowed(party: Party, run: MtDungeonSession, journal: Journey) {
	if (!isActiveMtHealZone(archive.configuration(run.mapId).map, run.position, run.flags)) return;
	const zone = `${run.mapId}:${key(run.position)}`;
	for (const member of await livingParty(party)) {
		for (let missing = member.maxLife - member.life; missing > 0; missing -= 100) {
			const response = await server.inject({
				method: 'GET',
				url: `/api/inventory/${member.id}/${Item.HOT_BREAD}`,
				headers: { cookie: createAuthCookie(server, party.user) }
			});
			expect(response.statusCode, response.body).toBe(200);
			journal.heals.items++;
			if (!journal.heals.zones.includes(zone)) journal.heals.zones.push(zone);
		}
	}
}

async function advance(party: Party, plan: BoundaryPlan, journal: Journey) {
	let run = await load(party);
	const cfg = archive.configuration(run.mapId);
	await healIfAllowed(party, run, journal);
	const tired = (await livingParty(party)).some(member => member.life * 3 < member.maxLife * 2);
	const healPath = plan === 'explore' && tired ? nextPath(cfg, run, 'heal', false) : undefined;
	const path = healPath ?? nextPath(cfg, run, plan, plan === 'explore' && journal.gold === 0);
	if (!path?.length) throw new Error('No next movement');
	const flush = path.findIndex(step => step.flush);
	const commands = path.slice(0, flush < 0 ? 10 : Math.min(10, flush + 1)).map(step => step.command);
	const moved = await call<{ accepted: number; goldAwarded?: number }>(party, 'POST', '/commands', {
		revision: run.revision,
		commands
	});
	for (const command of commands.slice(0, moved.accepted)) {
		journal.floors.add(`${run.mapId}:${command.l}`);
		if (command.dl !== 0) journal.stairs[command.dl < 0 ? 'up' : 'down']++;
	}
	journal.moves += moved.accepted;
	journal.gold += moved.goldAwarded ?? 0;
	run = await load(party);
	journal.floors.add(`${run.mapId}:${run.position.l}`);
	for (const [level, floor] of cfg.map.levels.entries()) {
		for (const { doors } of floor.rooms) {
			for (const door of doors) {
				if (door.key !== null && run.flags.includes(getMtFlagIndex(cfg.map, level, door.x, door.y)))
					journal.keyDoors.add(`${run.mapId}:${level}:${door.x}:${door.y}`);
			}
		}
	}
	return run;
}

async function resolve(party: Party, run: MtDungeonSession, journal: Journey) {
	if (!run.pending) return;
	const { kind, itemValue } = run.pending;
	if (kind !== 'guardian' && kind !== 'scenario') return;
	const { encounter } = await call<{ encounter: { kind: string; status: string } }>(party, 'GET', '/encounter?lang=es');
	const scenario = `${run.mapId}:${itemValue}`;
	if (encounter.kind === 'scenario') {
		const result = await call<{ reward: { type: string } }>(party, 'POST', '/scenario/resolve', {
			revision: run.revision,
			lang: 'es'
		});
		journal.scenarios[scenario] = result.reward.type;
		return;
	}
	if (kind === 'scenario') expect(encounter.status, scenario).toBe('ready-for-combat');
	const members = await prisma.dinoz.findMany({
		where: {
			userId: party.user.id,
			life: { gt: 0 },
			OR: [{ id: party.leaderDinozId }, { leaderId: party.leaderDinozId }]
		},
		select: { id: true, items: { select: { itemId: true } } }
	});
	for (const member of members) {
		for (const itemId of [Item.FIGHT_RATION, Item.SURVIVING_RATION]) {
			if (member.items.some(item => item.itemId === itemId)) continue;
			const response = await server.inject({
				method: 'PUT',
				url: `/api/inventory/equip/${member.id}`,
				headers: { cookie: createAuthCookie(server, party.user) },
				payload: { itemId, equip: true }
			});
			if (response.statusCode === 200) journal.rationsEquipped++;
			else expect(['backpackFull', 'notEnoughItems'], response.body).toContain(response.json().code);
		}
	}
	const prefix = kind === 'guardian' ? '/guardian/fight' : '/fight';
	const { token } = await call<{ token: string }>(party, 'POST', prefix + '/prepare', { revision: run.revision });
	const replay = !journal.receiptReplayed;
	const requests = Array.from({ length: replay ? 2 : 1 }, () =>
		call<FightResult>(party, 'POST', prefix + '/resolve', { token })
	);
	const [fight, repeated] = await Promise.all(requests);
	const threat = fight.fighters.filter(fighter => !fighter.attacker).map(fighter => fighter.name);
	journal.threats.push(threat);
	const health = await prisma.dinoz.findMany({
		where: {
			id: { in: fight.fighters.filter(fighter => fighter.attacker).map(fighter => fighter.id) },
			userId: party.user.id
		},
		select: { id: true, life: true },
		orderBy: { id: 'asc' }
	});
	journal.hitPoints.push(health.map(dinoz => dinoz.life));
	if (!fight.result) journal.defeats++;
	expect(fight.goldEarned).toBe(0);
	if (replay) {
		expect(repeated).toEqual(fight);
		journal.receiptReplayed = true;
	}
	if (fight.result) {
		if (kind === 'guardian') journal.guardians++;
		else journal.scenarios[scenario] = 'fight';
	}
	const after = await prismaMtDungeonRunRepository.load({ userId: party.user.id, leaderDinozId: party.leaderDinozId });
	if (!after) {
		journal.evacuations++;
		throw new EvacuatedDuringFight(`${run.mapId}:${key(run.pending.to)}`);
	}
	const ready = await call<{ used: number }>(party, 'POST', '/actions/irma', {
		revision: after.revision
	});
	journal.irmaUsed += ready.used;
}

async function navigate(party: Party, goal: BoundaryPlan, journal: Journey): Promise<MtDungeonSession> {
	for (let i = 0; i < 1_500; i++) {
		const run = await advance(party, goal, journal);
		if (run.pending?.kind === 'boundary-start' || run.pending?.kind === 'boundary-exit') return run;
		await resolve(party, run, journal);
	}
	throw new Error('Exploration budget exceeded');
}

async function reconnect(party: Party, run: MtDungeonSession) {
	const current = await call<{ revision: number; position: DungeonPoint }>(party, 'GET', '');
	expect(current).toMatchObject({ revision: run.revision, position: run.position });
	await server.close();
	await prisma.$disconnect();
	await openApp();
	expect(await call(party, 'GET', '')).toEqual(current);
	expect((await load(party)).fog).toEqual(run.fog);
}

async function reenterAfterEvacuation(party: Party, dungeon: Dungeon) {
	const headers = { cookie: createAuthCookie(server, party.user) };
	const members = await prisma.dinoz.findMany({ where: { id: { in: party.memberIds }, userId: party.user.id } });
	expect(members).toHaveLength(party.memberIds.length);
	for (const member of members) {
		expect(member.placeId).toBe(dungeon.entrance);
		const use = async (itemId: Item) => {
			const used = await server.inject({ method: 'GET', url: `/api/inventory/${member.id}/${itemId}`, headers });
			expect(used.statusCode, used.body).toBe(200);
		};
		if (member.life <= 0) await use(Item.POTION_ANGEL);
		for (let missing = member.maxLife - Math.max(member.life, 1); missing > 0; missing -= 100)
			await use(Item.HOT_BREAD);
		if (!member.fight) await use(Item.POTION_IRMA);
	}
	await restorePartyMembership(party);
	await call(party, 'POST', '/start', { leaderDinozId: party.leaderDinozId }, 201);
}

async function restorePartyMembership(party: Party) {
	const headers = { cookie: createAuthCookie(server, party.user) };
	const ungrouped = await prisma.dinoz.findMany({
		where: {
			id: { in: party.memberIds, not: party.leaderDinozId },
			userId: party.user.id,
			leaderId: null
		},
		select: { id: true }
	});
	for (const member of ungrouped) {
		const followed = await server.inject({
			method: 'POST',
			url: `/api/dinoz/${member.id}/follow/${party.leaderDinozId}`,
			headers
		});
		expect(followed.statusCode, followed.body).toBe(200);
	}
}

async function journey(party: Party, dungeon: Dungeon) {
	const journal: Journey = {
		moves: 0,
		floors: new Set(),
		stairs: { up: 0, down: 0 },
		guardians: 0,
		scenarios: {},
		forward: 0,
		backward: 0,
		irmaUsed: 0,
		gold: 0,
		reconnected: false,
		receiptReplayed: false,
		keyDoors: new Set(),
		threats: [],
		hitPoints: [],
		rationsEquipped: 0,
		heals: { zones: [], items: 0 },
		evacuations: 0,
		defeats: 0
	};
	await call(party, 'POST', '/start', { leaderDinozId: party.leaderDinozId }, 201);
	const initial = await load(party);
	expect(initial.position).toEqual(archive.configuration(initial.mapId).map.start);
	await saveEvidence(`${dungeon.id}-entry`, {
		view: await call(party, 'GET', '/view'),
		session: await call(party, 'GET', '')
	});
	if (dungeon.id === 'mbegin') {
		await advance(party, 'explore', journal);
		await resolve(party, await load(party), journal);
		await reconnect(party, await load(party));
		journal.reconnected = true;
	}
	let elapsed = Date.now();
	try {
		for (;;) {
			let atExit: MtDungeonSession;
			try {
				atExit = await navigate(party, 'explore', journal);
			} catch (error) {
				if (!(error instanceof EvacuatedDuringFight) || journal.evacuations > 6) throw error;
				await reenterAfterEvacuation(party, dungeon);
				continue;
			}
			expect(atExit.pending?.kind).toBe('boundary-exit');
			const number = Number(atExit.mapId.at(-1));
			if (number + 1 === archive.definition(dungeon.id).stages.length) {
				const wallet = { userId_type: { userId: party.user.id, type: 'GOLD' as const } };
				const before = await prisma.userWallet.findUniqueOrThrow({ where: wallet });
				await saveEvidence(`${dungeon.id}-exit`, {
					view: await call(party, 'GET', '/view'),
					session: await call(party, 'GET', '')
				});
				expect(await call(party, 'POST', '/world/exit', { revision: atExit.revision, lang: 'es' })).toMatchObject({
					kind: 'complete',
					placeId: dungeon.exit
				});
				expect(await prisma.userWallet.findUniqueOrThrow({ where: wallet })).toEqual(before);
				expect(
					await prisma.monislDungeonCompletion.findUnique({
						where: { userId_dungeonId: { userId: party.user.id, dungeonId: dungeon.id } }
					})
				).toMatchObject({ finalMapId: atExit.mapId });
				break;
			}
			await call(party, 'POST', '/transition', { revision: atExit.revision, action: 'forward' });
			journal.forward++;
			if (dungeon.id === 'mcuzco' && number === 0 && journal.backward === 0) {
				const start = await navigate(party, 'start', journal);
				await call(party, 'POST', '/transition', { revision: start.revision, action: 'backward' });
				journal.backward++;
				const restored = await load(party);
				expect(restored.keys).toEqual(atExit.keys);
				expect(restored.flags).toEqual(atExit.flags);
				const exit = await navigate(party, 'exit', journal);
				await call(party, 'POST', '/transition', { revision: exit.revision, action: 'forward' });
				journal.forward++;
			}
		}
	} finally {
		elapsed = Date.now() - elapsed;
		await saveEvidence(dungeon.id + '-journal', {
			...journal,
			floors: [...journal.floors],
			keyDoors: [...journal.keyDoors],
			durationMs: elapsed
		});
	}
	expect(journal.guardians).toBeGreaterThan(0);
	expect(journal.keyDoors.size).toBeGreaterThan(0);
	expect(await prisma.mtDungeonRun.count({ where: { leaderDinozId: party.leaderDinozId } })).toBe(0);
	return journal;
}

it.each(dungeons)(
	'J7.5 $id entrance-to-exit route with real encounters and ordinary recovery when needed',
	async dungeon => {
		const party = await prepareAccount(dungeon);
		const { user } = party;
		const journal = await journey(party, dungeon);
		const reserve = await prisma.monislDungeonGoldReserve.findUniqueOrThrow({
			where: { userId_dungeonId: { userId: user.id, dungeonId: dungeon.id } },
			include: { deposits: true }
		});
		expect(reserve.totalGold).toBeGreaterThanOrEqual(dungeon.min);
		expect(reserve.totalGold).toBeLessThanOrEqual(dungeon.max);
		expect(reserve.deposits).toHaveLength(dungeon.deposits);
		expect(reserve.deposits.some(deposit => deposit.claimedAt !== null)).toBe(true);
		expect(reserve.deposits.reduce((sum, deposit) => sum + deposit.amount, 0)).toBe(reserve.totalGold);
		expect(journal.gold).toBe(
			reserve.deposits.filter(deposit => deposit.claimedAt !== null).reduce((sum, deposit) => sum + deposit.amount, 0)
		);
		const claimedChests = await prisma.monislDungeonChestClaim.count({
			where: { userId: user.id, dungeonId: dungeon.id }
		});
		if (dungeon.id !== 'mcuzco') expect(claimedChests).toBe(dungeon.chests);
		expect(Object.values(journal.scenarios).filter(kind => kind === 'fight')).toHaveLength(
			dungeon.id === 'mquetz' ? 6 : dungeon.id === 'mcuzco' ? 1 : 0
		);
		if (dungeon.id === 'mcuzco') {
			expect(journal.floors.size).toBe(12);
			expect(journal.backward).toBe(1);
			expect(journal.scenarios['mcuzco_2:1']).toBe('none');
			expect(journal.scenarios['mcuzco_2:2']).toBe('none');
			expect(journal.threats).toContainEqual(['cuzbos']);
			expect(
				await prisma.dinozStatus.count({
					where: { dinozId: party.leaderDinozId, statusId: DinozStatusId.CUSCOUZ_MALEDICTION }
				})
			).toBe(1);
			expect(getEffectiveArmor(2, true)).toBe(0.63);
		}
		await saveEvidence(dungeon.id + '-economy', {
			deposits: reserve.deposits.length,
			claimed: reserve.deposits.filter(deposit => deposit.claimedAt !== null).length,
			chests: claimedChests,
			total: reserve.totalGold,
			paid: journal.gold
		});
	},
	360_000
);
