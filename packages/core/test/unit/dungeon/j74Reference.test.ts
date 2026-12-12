import { createHash } from 'node:crypto';

import { expect, it } from 'vitest';

import {
	compileMtDungeonBlockRules,
	effectiveMtDungeonScenarioIcons
} from '../../../src/models/dungeon/dungeon.blocks.js';
import { decodeMtDungeon } from '../../../src/models/dungeon/dungeon.codec.js';
import { decideMtDungeonMove, revealMtDungeonFog } from '../../../src/models/dungeon/dungeon.exploration.js';
import { MT_DUNGEON_DEFINITIONS, MT_DUNGEON_MAPS_ENCODED } from '../../../src/models/dungeon/dungeon.mtData.js';
import { selectMtGuardianSprite } from '../../../src/models/dungeon/dungeon.originalEvidence.js';
import { restoreMtDungeonProgress, snapshotMtDungeonProgress } from '../../../src/models/dungeon/dungeon.progress.js';
import { MtRand } from '../../../src/models/dungeon/dungeon.rand.js';
import { isMtFogRevealed } from '../../../src/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession, isValidMtDungeonSession } from '../../../src/models/dungeon/dungeon.session.js';
import type { DungeonIcon } from '../../../src/models/dungeon/dungeon.types.js';

// Current decoded archive baseline. Hash includes ordered room geometry and walkable cells, not just counts.
const archive = [
	[
		'katak_0',
		[50, 50, 4],
		141,
		158,
		32,
		[26, 39, 0],
		[22, 43, 3],
		'95c4a20d0f36b35acd813176becaeb4bbb6c88831b69e12a4c8187a179c5d534'
	],
	[
		'labo_0',
		[24, 24, 6],
		52,
		65,
		16,
		[21, 22, 0],
		[12, 22, 5],
		'2c97fcd40833f6f8b955ea4e8247a5fa1534520fb32f51c42847f3a881152b55'
	],
	[
		'mbegin_0',
		[150, 50, 1],
		53,
		52,
		13,
		[25, 40, 0],
		[99, 36, 0],
		'a437f5edcb17ba47b9f52e42debed053bc9c63798901ca0f2c7c5067c6a7d420'
	],
	[
		'mcuzco_0',
		[100, 100, 1],
		109,
		111,
		34,
		[72, 38, 0],
		[22, 51, 0],
		'fae5e9a2c674280fc11e493a9bcd3d7a8f390750e4aeb492467f386a37c09f79'
	],
	[
		'mcuzco_1',
		[40, 40, 9],
		193,
		233,
		37,
		[1, 32, 0],
		[34, 8, 0],
		'd9a83aa9b40b7caddc62be7f294371f582afbb71f9fcfb5d21ece4240e329786'
	],
	[
		'mcuzco_2',
		[30, 30, 2],
		21,
		22,
		6,
		[19, 11, 0],
		[10, 1, 1],
		'5a50d5017a87817ea0f2559245af54ae703651dec563e12c0636b726b462c4f4'
	],
	[
		'mquetz_0',
		[150, 100, 1],
		82,
		82,
		33,
		[123, 31, 0],
		[90, 88, 0],
		'8a9e78dc572f42fa0ce931da8a74b6c9ff733916dc565c7a543294800de1cc9e'
	],
	[
		'stepp_0',
		[100, 100, 1],
		73,
		73,
		20,
		[14, 51, 0],
		[97, 8, 0],
		'bd6b187d7de4f1789d0bc7c353409da8b508bf720786ab9bd874a2d0065425ed'
	],
	[
		'stepp_1',
		[100, 100, 1],
		87,
		90,
		25,
		[44, 79, 0],
		[53, 36, 0],
		'b15c0c033555d66774ecc4b01b7cf6d3c18a85cf2dbdac907c254f715eb8d165'
	],
	[
		'stepp_2',
		[50, 50, 4],
		112,
		133,
		18,
		[19, 28, 0],
		[42, 29, 2],
		'44fe980f43f2d49565760cc2e8ca600ad5277459700a1b71bc825a737b8fcb5a'
	],
	[
		'stepp_3',
		[30, 30, 1],
		14,
		13,
		4,
		[28, 19, 0],
		[2, 22, 0],
		'6213168c725f0d456cbbf55948fe79cf1d40086a8d2ad6b6311afd0ea456975a'
	]
] as const;

const map = (mapId: (typeof archive)[number][0]) => decodeMtDungeon(MT_DUNGEON_MAPS_ENCODED[`${mapId}.xml`]).structure;

it.each(archive)(
	'matches the decoded archive for %s',
	(mapId, size, roomCount, doorCount, itemCount, start, exit, hash) => {
		const decoded = map(mapId);
		const rooms = decoded.levels.flatMap(level => level.rooms);
		expect([decoded.width, decoded.height, decoded.levels.length]).toEqual(size);
		expect(rooms).toHaveLength(roomCount);
		expect(rooms.flatMap(room => room.doors)).toHaveLength(doorCount);
		expect(rooms.filter(room => room.item)).toHaveLength(itemCount);
		expect([decoded.start.x, decoded.start.y, decoded.start.l]).toEqual(start);
		expect([decoded.exit.x, decoded.exit.y, decoded.exit.l]).toEqual(exit);
		expect(
			createHash('sha256')
				.update(
					JSON.stringify(decoded, (_key, value: unknown) =>
						value !== null && typeof value === 'object' && !Array.isArray(value)
							? Object.fromEntries(
									Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
								)
							: value
					)
				)
				.digest('hex')
		).toBe(hash);
	}
);

it.each([
	[1772, [216, 101, 104, 233, 168]],
	[2719, [149, 178, 165, 88, 25]],
	[199, [68, 137, 87, 142, 143]]
] as const)('matches the MT draw sequence for a real tile seed (%s)', (seed, values) => {
	const rand = new MtRand(0);
	rand.initSeed(seed);
	expect(Array.from({ length: values.length }, () => rand.random(256))).toEqual(values);
});

it('preserves explored cells across a serialized checkpoint and validates the loaded session', () => {
	const cfg = { mapId: 'mbegin_0', map: map('mbegin_0') };
	const run = createMtDungeonSession(cfg);
	const discovered = { ...cfg.map.exit };
	const visible = (fog: number[], point: typeof run.position) =>
		isMtFogRevealed(Uint8Array.from(fog), cfg.map, point.l, point.x, point.y);
	expect(visible(run.fog!, run.position)).toBe(true);
	expect(visible(run.fog!, discovered)).toBe(false);
	// Isolate discovery and persistence from traversal, without claiming a route to the exit.
	run.fog = Array.from(revealMtDungeonFog(cfg.map, Uint8Array.from(run.fog!), discovered));
	const restored = restoreMtDungeonProgress(
		createMtDungeonSession(cfg),
		JSON.parse(JSON.stringify(snapshotMtDungeonProgress(run))),
		() => cfg
	);
	expect(restored.position).toEqual(run.position);
	expect(visible(restored.fog!, discovered)).toBe(true);
	expect(isValidMtDungeonSession(restored, cfg)).toBe(true);
	expect(isValidMtDungeonSession({ ...restored, position: { ...restored.position, x: -1 } }, cfg)).toBe(false);
	expect(isValidMtDungeonSession({ ...restored, fog: [] }, cfg)).toBe(false);
});

it('distinguishes a real sewer wall, a walkable tile and an ordinary guardian marker', () => {
	const cfg = { mapId: 'mbegin_0', map: map('mbegin_0') };
	const run = createMtDungeonSession(cfg);
	const state = { ...run, fog: Uint8Array.from(run.fog!), flags: new Set<number>() };
	expect(decideMtDungeonMove({ map: cfg.map, state, direction: 'north' })).toEqual({
		kind: 'blocked',
		reason: 'solid-wall'
	});
	expect(decideMtDungeonMove({ map: cfg.map, state, direction: 'south' })).toMatchObject({
		kind: 'command',
		moved: true,
		position: { x: 25, y: 41, l: 0 }
	});
	const from = { x: 22, y: 40, l: 0 };
	expect(decideMtDungeonMove({ map: cfg.map, state: { ...state, position: from }, direction: 'south' })).toMatchObject({
		kind: 'command',
		moved: true,
		sendNow: true,
		events: [{ kind: 'guardian', x: 22, y: 41 }]
	});
	const monsters = MT_DUNGEON_DEFINITIONS.fr.find(d => d.id === 'mbegin')!.monsters;
	expect(
		selectMtGuardianSprite({
			x: 22,
			y: 41,
			width: cfg.map.width,
			height: cfg.map.height,
			serverMonsterSprites: monsters
		})
	).toEqual({ seed: 1141, index: 0, sprite: 'minimo' });
});

it('requires the tablet flag to clear the historical last passage of Cuzcús', () => {
	const decoded = map('mcuzco_2');
	const original = MT_DUNGEON_DEFINITIONS.fr.find(d => d.id === 'mcuzco')!;
	const rules = compileMtDungeonBlockRules(decoded, original.stages[2]!.scenarios);
	expect(rules).toEqual([{ scenarioIndex: 2, requiredFlags: [1623] }]);
	const icons: DungeonIcon[] = [
		{ kind: 'DIMonster', monster: 'cuzbos' },
		{ kind: 'DIIcon', icon: 'chest' },
		{ kind: 'DIBlock' }
	];
	const state = {
		...createMtDungeonSession({ mapId: 'mcuzco_2', map: decoded }, false),
		position: { x: 15, y: 5, l: 1 },
		fog: null,
		flags: new Set<number>()
	};
	const move = (flags: number[]) =>
		decideMtDungeonMove({
			map: decoded,
			scenarioIcons: effectiveMtDungeonScenarioIcons(icons, rules, flags),
			state: { ...state, flags: new Set(flags) },
			direction: 'east'
		});
	expect(move([])).toEqual({ kind: 'blocked', reason: 'scenario-block' });
	expect(move([1623])).toMatchObject({ kind: 'command', moved: true, position: { x: 16, y: 5, l: 1 } });
});
