import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { isMtDungeonBlockUnlocked } from '@dinorpg/core/models/dungeon/dungeon.blocks.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	mtDungeonRunData,
	prismaMtDungeonRunRepository
} from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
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
const config = archive.configuration('mquetz_0');
const directions = [
	[1, 0],
	[-1, 0],
	[0, 1],
	[0, -1]
] as const;
const encounters = [
	{ index: 0, count: 1 },
	{ index: 1, count: 1 },
	{ index: 2, count: 1 },
	{ index: 3, count: 1 },
	{ index: 6, count: 3 },
	{ index: 7, count: 3 }
] as const;

let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(cleanDatabase);
afterAll(async () => {
	await server.close();
	await prisma.$disconnect();
});

function scenarioPoint(index: number) {
	const item = config.map.levels[0]!.rooms.map(room => room.item).find(
		item => item?.kind === 'IScenario' && item.value === index
	);
	if (!item) throw new Error('Missing original Quetzaco scenario ' + index);
	return { x: item.x, y: item.y, l: 0 };
}

async function fixture(powerful: boolean) {
	const user = await createTestUser({ withTutorial: false });
	const leader = await createTestDinoz({
		userId: user.id,
		placeId: PlaceEnum.FORET_KAZE_KAMI,
		canRename: false,
		fight: true,
		life: powerful ? 2_000 : 1,
		maxLife: powerful ? 2_000 : 100,
		level: powerful ? 60 : 1,
		nbrUpFire: powerful ? 500 : 1,
		remaining: 100
	});
	const identity = { userId: user.id, leaderDinozId: leader.id };
	expect(await prismaMtDungeonRunRepository.createIfAbsent(identity, createMtDungeonSession(config))).toBe(true);
	const run = await prisma.mtDungeonRun.findFirstOrThrow({ where: identity });
	return { user, leader, identity, run };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function request(f: Fixture, path: string, payload?: InjectOptions['payload'], user = f.user) {
	return server.inject({
		method: payload === undefined ? 'GET' : 'POST',
		url: '/api/dungeon/mt/' + f.leader.id + path,
		headers: { cookie: createAuthCookie(server, user) },
		payload
	});
}

function json(response: Awaited<ReturnType<typeof request>>, status = 200) {
	expect(response.statusCode, response.body).toBe(status);
	return response.json();
}

async function session(f: Fixture) {
	const stored = await prismaMtDungeonRunRepository.load(f.identity);
	if (!stored) throw new Error('Quetzaco expedition missing');
	return stored;
}

function gold(f: Fixture) {
	return prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: f.user.id, type: 'GOLD' } } });
}

// Place the fixture adjacent to a real tile while keeping its flags, fog and revision.
// The next movement and its consequences are executed through the public routes.
async function approach(f: Fixture, to: { x: number; y: number; l: number }) {
	const saved = await session(f);
	expect(saved.pending).toBeNull();
	const floor = config.map.levels[to.l]!;
	for (const [dx, dy] of directions) {
		const position = { x: to.x - dx, y: to.y - dy, l: to.l };
		if (!floor.table[position.x]?.[position.y]) continue;
		await prisma.mtDungeonRun.update({
			where: { id: f.run.id },
			data: mtDungeonRunData({ ...saved, position })
		});
		return { revision: saved.revision, commands: [{ ...position, dx, dy, dl: 0 }] };
	}
	throw new Error('Quetzaco tile has no adjacent floor');
}

async function enterScenario(f: Fixture, index: number) {
	const commands = await approach(f, scenarioPoint(index));
	const result = json(await request(f, '/commands', commands));
	expect(result.session.pending).toEqual({ kind: 'scenario' });
	return result.session.revision as number;
}

describe('Q-A Quetzaco special encounters', () => {
	it('settles all six real rosters and opens only the satisfied combat gates', async () => {
		const f = await fixture(true);
		await prisma.dinozCatch.create({ data: { dinozId: f.leader.id, hp: 10, monsterId: Monster.MINIMOUK } });
		const completed = new Set<number>();
		const dependencies = new Map([
			[5, [1, 2, 3]],
			[8, [6, 7]],
			[11, [0]]
		]);
		const balance = (await gold(f)).amount;
		const seeds = new Set<string>();

		for (const { index, count } of encounters) {
			// A test-only refill replaces waiting for the next ordinary action.
			await prisma.dinoz.update({
				where: { id: f.leader.id },
				data: { life: f.leader.maxLife, fight: true }
			});
			const revision = await enterScenario(f, index);
			const prepared = json(await request(f, '/fight/prepare', { revision }));
			expect(Object.keys(prepared)).toEqual(['token']);
			const attempt = await prisma.mtDungeonFightAttempt.findUniqueOrThrow({ where: { token: prepared.token } });
			expect(attempt).toMatchObject({ scenarioIndex: index, monsterKeys: Array<string>(count).fill('singmu') });
			expect(attempt.fightSeed).toMatch(/^[0-9a-f]{64}$/);
			expect(attempt.fightSeed).not.toBe(prepared.token);
			seeds.add(attempt.fightSeed);

			const resolve = () => request(f, '/fight/resolve', prepared);
			const settlements = await Promise.all(index === 0 ? [resolve(), resolve()] : [resolve()]);
			const result: FightResult = json(settlements[0]!);
			expect(result).toMatchObject({ result: true, goldEarned: 0 });
			expect(result.fighters.filter(fighter => !fighter.attacker)).toEqual(
				Array.from({ length: count }, () => expect.objectContaining({ type: FighterType.MONSTER, display: 'singmu' }))
			);
			if (index === 0) {
				expect(json(settlements[1]!)).toEqual(result);
				expect(result.fighters).toContainEqual(
					expect.objectContaining({ attacker: true, type: FighterType.REINFORCEMENT })
				);
				const after = await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } });
				expect(json(await resolve())).toEqual(result);
				expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: f.leader.id } })).toEqual(after);
			}

			const saved = await session(f);
			const { x, y, l } = scenarioPoint(index);
			expect(saved.position).toEqual({ x, y, l });
			expect(saved.flags).toContain(getMtFlagIndex(config.map, l, x, y));
			completed.add(index);
			for (const [gate, required] of dependencies) {
				expect(isMtDungeonBlockUnlocked(config.blockRules, gate, saved.flags)).toBe(
					required.every(id => completed.has(id))
				);
			}
			expect(isMtDungeonBlockUnlocked(config.blockRules, 12, saved.flags)).toBe(false);
		}

		expect(seeds.size).toBe(encounters.length);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(encounters.length);
		expect(
			await prisma.dinozStatus.count({ where: { dinozId: f.leader.id, statusId: DinozStatusId.CUSCOUZ_MALEDICTION } })
		).toBe(0);
		expect((await gold(f)).amount).toBe(balance);
		expect(await prisma.monislDungeonCompletion.count({ where: { userId: f.user.id } })).toBe(0);
	});

	it('retains a confirmed defeat without crediting the Demyo or opening the gate', async () => {
		const f = await fixture(false);
		const revision = await enterScenario(f, 0);
		const { token } = json(await request(f, '/fight/prepare', { revision }));
		const result = json(await request(f, '/fight/resolve', { token }));
		expect(result).toMatchObject({ result: false, xpEarned: 0, goldEarned: 0 });
		const { x, y, l } = scenarioPoint(0);
		const saved = await prismaMtDungeonRunRepository.load(f.identity);
		expect(saved?.flags ?? []).not.toContain(getMtFlagIndex(config.map, l, x, y));
		expect(isMtDungeonBlockUnlocked(config.blockRules, 11, saved?.flags ?? [])).toBe(false);
		expect(json(await request(f, '/fight/resolve', { token }))).toEqual(result);
		expect(await prisma.mtDungeonFightReceipt.count({ where: { userId: f.user.id } })).toBe(1);
	});
});

describe('Q-B Quetzaco exploration', () => {
	it('collects an original key, then opens its door through movement', async () => {
		const f = await fixture(true);
		const rooms = config.map.levels[0]!.rooms;
		const key = rooms.map(room => room.item).find(item => item?.kind === 'IKey');
		const door = rooms.flatMap(room => room.doors).find(door => door.key === key?.value);
		if (!key || !door) throw new Error('Original Quetzaco key and door missing');

		const doorPoint = { x: door.x, y: door.y, l: 0 };
		const first = await approach(f, doorPoint);
		const shut = json(await request(f, '/commands', first));
		expect(shut).toMatchObject({ blockedDoor: 'missing-key', requiredKey: key.value });
		expect(shut.session.position).not.toEqual(doorPoint);
		expect(json(await request(f, '/commands', first), 409)).toMatchObject({ code: 'conflict' });

		const collect = json(await request(f, '/commands', await approach(f, { x: key.x, y: key.y, l: 0 })));
		expect(collect.session.keyIds).toContain(key.value);
		const crossing = json(await request(f, '/commands', await approach(f, doorPoint)));
		expect(crossing.session.position).toEqual(doorPoint);
		expect((await session(f)).flags).toContain(getMtFlagIndex(config.map, 0, door.x, door.y));
	});

	it('reads the scroll through HTTP, opens gate 12 and keeps a read-only journal', async () => {
		const f = await fixture(true);
		const blocked = await approach(f, scenarioPoint(12));
		expect(json(await request(f, '/commands', blocked), 409)).toMatchObject({ code: 'blocked' });
		expect(json(await request(f, '/journal?lang=es')).entries).toEqual([]);

		const revision = await enterScenario(f, 4);
		const result = json(await request(f, '/scenario/resolve', { revision, lang: 'es' }));
		expect(result.reward).toEqual({ type: 'none' });
		const after = await session(f);
		expect(isMtDungeonBlockUnlocked(config.blockRules, 12, after.flags)).toBe(true);
		expect(json(await request(f, '/scenario/resolve', { revision, lang: 'es' }), 409)).toMatchObject({
			code: 'stale-revision'
		});
		const journal = json(await request(f, '/journal?lang=es'));
		expect(journal.entries).toEqual([expect.objectContaining({ icon: 'scroll', text: expect.any(String) })]);
		expect(json(await request(f, '/journal?lang=es'))).toEqual(journal);
		const intruder = await createTestUser({ withTutorial: false });
		json(await request(f, '/journal?lang=es', undefined, intruder), 404);
		expect(await session(f)).toEqual(after);
		expect(await prisma.monislDungeonChestClaim.count({ where: { userId: f.user.id } })).toBe(0);
		expect(await prisma.userItems.count({ where: { userId: f.user.id } })).toBe(0);
		expect(await prisma.monislDungeonGoldReserve.count({ where: { userId: f.user.id } })).toBe(0);

		const crossing = json(await request(f, '/commands', await approach(f, scenarioPoint(12))));
		expect(crossing.session.pending).toEqual({ kind: 'scenario' });
		const opened = json(await request(f, '/scenario/resolve', { revision: crossing.session.revision, lang: 'es' }));
		expect(opened.session.position).toEqual(scenarioPoint(12));
		expect(opened.reward).toEqual({ type: 'none' });
	});
});
