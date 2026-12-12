import { createMtDungeonFog, revealMtDungeonFog } from '@dinorpg/core/models/dungeon/dungeon.exploration.js';
import { getMtFlagIndex, isMtFogRevealed } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { applyMtDungeonCommandBatch, createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { mtDungeonRunData } from '../../../src/Dungeon/Repository/prismaMtDungeonRun.repository.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';
import { prisma } from '../../../src/prisma.js';
import buildServer from '../../../src/server.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';
import { createFixturePlayerSession } from '../../helpers/player-session.js';

const feature = vi.hoisted(() => ({ enabled: false }));
vi.mock('../../../src/config/game.config.js', async importer => {
	const { default: config } = await importer<typeof import('../../../src/config/game.config.js')>();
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

const archive = getMtDungeonArchive();
const route = '/api/dungeon/mt';
let server: FastifyInstance;
const sessions = new Map<string, Promise<string>>();
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(async () => {
	feature.enabled = false;
	sessions.clear();
	await cleanDatabase();
});
afterAll(async () => server.close());

async function headers(user: Awaited<ReturnType<typeof createTestUser>>) {
	let session = sessions.get(user.id);
	if (!session) {
		session = createFixturePlayerSession(user.id);
		sessions.set(user.id, session);
	}
	return { cookie: await session };
}

async function fixture(mapId: string, setup?: (session: ReturnType<typeof createMtDungeonSession>) => void) {
	const user = await createTestUser({ withTutorial: false });
	const definition = archive.definition(mapId.split('_')[0]!);
	const entrance = Object.values(placeListv2).find(place => place.name === definition.enter.place)!;
	const leader = await createTestDinoz({ userId: user.id, placeId: entrance.placeId, canRename: false, fight: true });
	const cfg = archive.configuration(mapId);
	const session = createMtDungeonSession(cfg);
	setup?.(session);
	const run = await prisma.mtDungeonRun.create({
		data: { userId: user.id, leaderDinozId: leader.id, ...mtDungeonRunData(session) }
	});
	const url = route + '/' + leader.id;
	return {
		user,
		leader,
		cfg,
		session,
		run,
		url,
		get: async (suffix = '') => server.inject({ url: url + suffix, headers: await headers(user) }),
		post: async (suffix: string, payload: object) =>
			server.inject({ method: 'POST', url: url + suffix, headers: await headers(user), payload })
	};
}

function json(response: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['get']>>, status = 200) {
	expect(response.statusCode, response.body).toBe(status);
	expect(response.headers['cache-control']).toBe('private, no-store');
	return response.json();
}

const publicSessionFields = [
	'boundaryAction',
	'keyIds',
	'locked',
	'mapId',
	'pending',
	'position',
	'revision',
	'suspended'
];
const privateFields =
	/"(?:roomIds|stageStates|flags|itemValue|pendingJson|monsterKeys|rawMapValue|scenarioIndexes|scenarioIndex|requiredFlags|fightSeed|definitionHash|totalGold|pendingGold|randomSeed)"\s*:/;

it.each(['stepp_0', 'katak_0', 'labo_0', 'mbegin_0', 'mquetz_0', 'mcuzco_0'])(
	'only projects the authorized initial view and session of %s',
	async mapId => {
		const f = await fixture(mapId, session => {
			session.stageStates[mapId] = { keys: [true], flags: [1], fog: [255] };
		});
		const response = json(await f.get());
		expect(Object.keys(response).sort()).toEqual(
			[...publicSessionFields, ...(response.suspended ? ['runId'] : [])].sort()
		);
		expect(response.position).toEqual(f.session.position);
		const view = await f.get('/view');
		const visible = json(view);
		expect(visible.tower).toBe(Boolean(f.cfg.tower));
		expect(visible.scene.floor.length).toBeGreaterThan(0);
		for (const cell of [
			...visible.scene.floor,
			...visible.scene.features,
			...visible.scene.walls,
			...visible.guardianSprites
		])
			expect(isMtFogRevealed(Uint8Array.from(f.session.fog!), f.cfg.map, visible.scene.level, cell.x, cell.y)).toBe(
				true
			);
		expect(view.body).not.toMatch(privateFields);
		expect(json(await f.get('/journal?lang=es')).entries).toEqual([]);
		expect(json(await f.get('/encounter?lang=de')).encounter).toBeNull();
		expect(await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } })).toEqual(f.run);
	}
);

it('restricts the catalog to titles and serves the owned introduction in the four languages', async () => {
	const f = await fixture('labo_0');
	for (const lang of ['es', 'fr', 'en', 'de']) {
		const catalog = json(await server.inject({ url: route + '/catalog?lang=' + lang, headers: await headers(f.user) }));
		expect(catalog).toHaveLength(6);
		for (const entry of catalog) expect(Object.keys(entry).sort()).toEqual(['id', 'languageUsed', 'name', 'suspended']);
		const historical = archive.localizedDefinition('labo', lang);
		expect(json(await f.get('/introduction?lang=' + lang))).toEqual({
			dungeonId: 'labo',
			name: historical.definition.name,
			text: historical.definition.enter.text,
			languageUsed: lang === 'de' ? 'fr' : lang
		});
	}
});

it('denies cross-account reads and ignores neither map nor revision overrides', async () => {
	const f = await fixture('stepp_0');
	const intruder = await createTestUser({ withTutorial: false });
	for (const suffix of ['', '/view', '/blocks', '/introduction', '/journal', '/encounter']) {
		const other = await server.inject({ url: f.url + suffix, headers: await headers(intruder) });
		expect(json(other, 404)).toEqual({ code: 'not-found' });
		expect((await server.inject({ url: f.url + suffix })).statusCode).toBe(401);
		expect((await f.get(suffix + '?mapId=mcuzco_2&x=44')).statusCode).toBe(400);
	}
	const command = { ...f.session.position, dx: 1, dy: 0, dl: 0 };
	expect(json(await f.post('/commands', { revision: 9001, commands: [command] }), 409)).toEqual({ code: 'conflict' });
	expect(json(await f.post('/commands', { revision: 0, commands: [command], gold: 2000 }), 400)).toEqual({
		code: 'invalid-commands'
	});
	const rejected = await f.post('/commands', { revision: 0, commands: [{ ...command, x: 444 }] });
	expect(json(rejected, 409)).toEqual({ code: 'stale-position', commandIndex: 0 });
	expect(await prisma.mtDungeonRun.findUnique({ where: { id: f.run.id } })).toEqual(f.run);
});

it('projects a newly visible block and only its unlocked state once prerequisites are fulfilled', async () => {
	const f = await fixture('mcuzco_2', session => {
		session.fog = session.fog!.map(() => 0);
	});
	const map = f.cfg.map;
	const rule = f.cfg.blockRules![0]!;
	const level = map.levels.findIndex(floor =>
		floor.rooms.some(({ item }) => item?.kind === 'IScenario' && item.value === rule.scenarioIndex)
	);
	const item = map.levels[level]!.rooms.find(
		({ item }) => item?.kind === 'IScenario' && item.value === rule.scenarioIndex
	)!.item!;
	const pos = { x: item.x, y: item.y, l: level };
	expect(json(await f.get('/blocks')).blocks).toEqual([]);
	f.session.position = pos;
	f.session.fog = [...revealMtDungeonFog(map, createMtDungeonFog(map), pos)];
	await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(f.session) });
	const locked = await f.get('/blocks');
	expect(json(locked).blocks).toContainEqual({ ...pos, unlocked: false });
	expect(locked.body).not.toMatch(privateFields);
	f.session.flags = [...rule.requiredFlags];
	await prisma.mtDungeonRun.update({ where: { id: f.run.id }, data: mtDungeonRunData(f.session) });
	expect(json(await f.get('/blocks')).blocks).toContainEqual({ ...pos, unlocked: true });
});

const scenarios = [
	['stepp_0', 'none', 'scroll'],
	['labo_0', 'object', 'chest'],
	['mcuzco_2', 'none', 'chest']
] as const;
it.each(scenarios)(
	'serves only the triggered %s %s narrative and journals it after legitimate settlement',
	async (mapId, kind, expectedIcon) => {
		feature.enabled = true;
		const cfg = archive.configuration(mapId);
		const stage = archive.definition(mapId.split('_')[0]!).stages[Number(mapId.split('_')[1])]!;
		const target = cfg.map.levels.flatMap((floor, l) =>
			floor.rooms.flatMap(({ item }) =>
				item?.kind === 'IScenario' &&
				stage.scenarios[item.value]?.kind.type === kind &&
				stage.scenarios[item.value]?.text
					? [{ x: item.x, y: item.y, l, index: item.value }]
					: []
			)
		)[0]!;
		const { x, y, l } = target;
		const base = createMtDungeonSession(cfg);
		const command = [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1]
		]
			.map(([dx, dy]) => ({ x: x - dx!, y: y - dy!, l, dx: dx!, dy: dy!, dl: 0 }))
			.find(c => {
				if (!cfg.map.levels[l]!.table[c.x]?.[c.y]) return false;
				const result = applyMtDungeonCommandBatch(cfg, { ...base, position: { x: c.x, y: c.y, l } }, [c]);
				return result.ok && result.pending?.kind === 'scenario' && result.pending.itemValue === target.index;
			})!;
		expect(command).toBeDefined();
		const f = await fixture(mapId, session => {
			session.position = { x: command.x, y: command.y, l };
			session.fog = [...revealMtDungeonFog(cfg.map, createMtDungeonFog(cfg.map), session.position)];
		});
		expect(json(await f.get('/encounter?lang=fr')).encounter).toBeNull();
		expect(json(await f.get('/journal?lang=fr')).entries).toEqual([]);
		const moved = await f.post('/commands', { revision: 0, commands: [command] });
		const state = json(moved).session;
		expect(state.pending).toEqual({ kind: 'scenario' });
		expect(moved.body).not.toMatch(privateFields);
		const preview = await f.get('/encounter?lang=fr');
		const publicEncounter = json(preview).encounter;
		const text = stage.scenarios[target.index]!.text;
		expect(publicEncounter.text).toBe(text);
		if (expectedIcon) expect(publicEncounter.messageIcon).toBe(expectedIcon);
		expect(preview.body).not.toMatch(privateFields);
		expect(publicEncounter).not.toHaveProperty('reward');
		const settled = await f.post('/scenario/resolve', { revision: state.revision, lang: 'fr' });
		expect(json(settled)).toMatchObject({
			message: text,
			session: { position: { x, y, l }, pending: null },
			reward: { type: kind === 'object' ? 'item' : kind }
		});
		expect(settled.body).not.toMatch(privateFields);
		expect(json(await f.get('/journal?lang=fr')).entries).toEqual([expect.objectContaining({ mapId, level: l, text })]);
		expect(json(await f.get('/encounter?lang=fr')).encounter).toBeNull();
		expect((await prisma.mtDungeonRun.findUniqueOrThrow({ where: { id: f.run.id } })).flags).toContain(
			getMtFlagIndex(cfg.map, l, x, y)
		);
		expect(json(await f.post('/scenario/resolve', { revision: state.revision, lang: 'fr' }), 409)).toEqual({
			code: 'stale-revision'
		});
	}
);

it('keeps the owned resume token for safe evacuation and persists the discovery snapshot without leaking it', async () => {
	const f = await fixture('mbegin_0');
	const session = json(await f.get());
	expect(session).toMatchObject({ suspended: true, boundaryAction: null, runId: f.run.id });
	expect(
		json(await f.post('/commands', { revision: 0, commands: [{ ...session.position, dx: 0, dy: 0, dl: 0 }] }), 409)
	).toEqual({ code: 'monisl-disabled', message: 'monisl-disabled', params: {} });
	const body = { runId: session.runId, revision: session.revision };
	const exit = json(await f.post('/suspended-exit', body));
	expect(exit).toMatchObject({ placeId: f.leader.placeId, cancelledPrepared: false });
	expect(json(await f.post('/suspended-exit', body))).toEqual(exit);
	expect(json(await f.get(), 404)).toEqual({ code: 'not-found' });
	const saved = await prisma.mtDungeonProgress.findFirstOrThrow({
		where: { userId: f.user.id, leaderDinozId: f.leader.id }
	});
	expect(saved.stageStates).toMatchObject({ mbegin_0: { fog: f.session.fog } });
});

it('opens a discovered door only with its key and returns the authorized door state', async () => {
	const { mapId, door, l } = ['stepp_0', 'stepp_1', 'stepp_2', 'stepp_3'].flatMap(mapId =>
		archive
			.configuration(mapId)
			.map.levels.flatMap((floor, l) =>
				floor.rooms.flatMap(room =>
					room.doors.filter(door => door.up === null && door.key !== null).map(door => ({ mapId, door, l }))
				)
			)
	)[0]!;
	const cfg = archive.configuration(mapId);
	const base = createMtDungeonSession(cfg);
	const command = [
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1]
	]
		.map(([dx, dy]) => ({ x: door.x - dx!, y: door.y - dy!, l, dx: dx!, dy: dy!, dl: 0 }))
		.find(c => {
			if (!cfg.map.levels[l]!.table[c.x]?.[c.y]) return false;
			const moved = applyMtDungeonCommandBatch(cfg, { ...base, position: { x: c.x, y: c.y, l } }, [c]);
			return moved.ok && moved.blockedDoor === 'missing-key';
		})!;
	const f = await fixture(mapId, session => {
		session.position = { x: command.x, y: command.y, l };
		session.fog = [...revealMtDungeonFog(cfg.map, createMtDungeonFog(cfg.map), session.position)];
	});
	const visibleDoor = (view: Awaited<ReturnType<typeof f.get>>, opened: boolean) =>
		expect(json(view).scene.features).toContainEqual(
			expect.objectContaining({ kind: 'door', x: door.x, y: door.y, opened })
		);
	visibleDoor(await f.get('/view'), false);
	const blocked = json(await f.post('/commands', { revision: 0, commands: [command] }));
	expect(blocked).toMatchObject({ blockedDoor: 'missing-key', requiredKey: door.key });
	expect(blocked.session.position).toEqual(f.session.position);
	await prisma.mtDungeonRun.update({
		where: { id: f.run.id },
		data: { keys: Array.from({ length: door.key! + 1 }, (_, index) => index === door.key) }
	});
	const moved = json(await f.post('/commands', { revision: blocked.session.revision, commands: [command] }));
	expect(moved).not.toHaveProperty('blockedDoor');
	expect(moved.session.keyIds).toEqual([door.key]);
	expect(moved.session.position).toEqual({ x: door.x, y: door.y, l });
	visibleDoor(await f.get('/view'), true);
});

it('replays an owned confirmed guardian receipt without publishing pending or seed data', async () => {
	const cfg = archive.configuration('stepp_0');
	const door = cfg.map.levels[0]!.rooms.flatMap(room => room.doors).find(
		door => door.up === null && door.key === null
	)!;
	const base = createMtDungeonSession(cfg);
	const command = [
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1]
	]
		.map(([dx, dy]) => ({ x: door.x - dx!, y: door.y - dy!, l: 0, dx: dx!, dy: dy!, dl: 0 }))
		.find(c => {
			if (!cfg.map.levels[0]!.table[c.x]?.[c.y]) return false;
			const arrived = applyMtDungeonCommandBatch(cfg, { ...base, position: { x: c.x, y: c.y, l: 0 } }, [c]);
			return arrived.ok && arrived.pending?.kind === 'guardian';
		})!;
	const f = await fixture('stepp_0', session => {
		session.position = { x: command.x, y: command.y, l: 0 };
		session.fog = [...revealMtDungeonFog(cfg.map, createMtDungeonFog(cfg.map), session.position)];
	});
	const view = json(await f.get('/view'));
	expect(view.guardianSprites).toContainEqual(expect.objectContaining({ x: door.x, y: door.y, source: 'door' }));
	const state = json(await f.post('/commands', { revision: 0, commands: [command] })).session;
	expect(state.pending).toEqual({ kind: 'guardian' });
	const prepared = json(await f.post('/guardian/fight/prepare', { revision: state.revision }));
	expect(Object.keys(prepared)).toEqual(['token']);
	const first = await f.post('/guardian/fight/resolve', prepared);
	const result = json(first);
	expect(first.body).not.toMatch(privateFields);
	expect(result.history.length).toBeGreaterThan(0);
	expect(json(await f.post('/guardian/fight/resolve', prepared))).toEqual(result);
	const other = await createTestUser({ withTutorial: false });
	const refused = await server.inject({
		method: 'POST',
		url: f.url + '/guardian/fight/resolve',
		headers: await headers(other),
		payload: prepared
	});
	expect(json(refused, 404)).toEqual({ code: 'not-found' });
	expect(await prisma.mtDungeonFightReceipt.count({ where: { token: prepared.token } })).toBe(1);
});

it('restores the owner’s discoveries on reentry without publishing stage snapshots', async () => {
	const f = await fixture('stepp_0', session => {
		const point = session.position;
		session.pending = { kind: 'boundary-start', from: point, to: point, flag: null, itemValue: null };
		session.locked = true;
	});
	expect(json(await f.get()).boundaryAction).toBe('surface-exit');
	const exited = json(await f.post('/world/exit', { revision: 0, lang: 'es' }));
	expect(exited.text).toBe(archive.localizedDefinition('stepp', 'es').definition.exit.text);
	const returned = await server.inject({
		method: 'POST',
		url: route + '/start',
		headers: await headers(f.user),
		payload: { leaderDinozId: f.leader.id }
	});
	expect(json(returned, 201)).toMatchObject({ mapId: 'stepp_0', pending: null });
	expect(returned.body).not.toMatch(privateFields);
	const active = await prisma.mtDungeonRun.findFirstOrThrow({ where: { userId: f.user.id } });
	expect(active.fog).toEqual(f.run.fog);
});
