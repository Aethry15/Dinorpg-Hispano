import type { MtDungeonScene } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { expect, it } from 'vitest';

import {
	projectMtDungeonFightResult,
	projectMtDungeonMessageIcon,
	projectMtDungeonScene,
	projectMtDungeonSession
} from '../../../src/Dungeon/Service/mtDungeonPublicProjection.js';
import { getMtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonRuntime.service.js';

const archive = getMtDungeonArchive();

it.each(['guardian', 'gold', 'heal', 'scenario', 'interact'] as const)(
	'projects only the pending kind for %s',
	kind => {
		const session = createMtDungeonSession(archive.configuration('stepp_0'));
		session.keys = [false, true, false, true];
		session.pending = { kind, from: session.position, to: { x: 15, y: 12, l: 1 }, flag: 741, itemValue: 40111 };
		session.stageStates.stepp_1 = { keys: [true], flags: [80], fog: [1] };
		expect(projectMtDungeonSession(session, 4)).toEqual({
			mapId: 'stepp_0',
			position: session.position,
			revision: 0,
			locked: false,
			suspended: false,
			keyIds: [1, 3],
			pending: { kind },
			boundaryAction: null
		});
	}
);

it.each(archive.definitions())('projects the boundaries of $id on the server', definition => {
	const count = definition.stages.length;
	for (let stage = 0; stage < count; stage++) {
		const session = createMtDungeonSession(archive.configuration(definition.id + '_' + stage));
		const template = { from: session.position, to: session.position, flag: null, itemValue: null };
		const start = projectMtDungeonSession({ ...session, pending: { kind: 'boundary-start', ...template } }, count);
		const exit = projectMtDungeonSession({ ...session, pending: { kind: 'boundary-exit', ...template } }, count);
		expect(start.boundaryAction).toBe(start.suspended ? null : stage === 0 ? 'surface-exit' : 'backward');
		expect(exit.boundaryAction).toBe(exit.suspended ? null : stage === count - 1 ? 'surface-exit' : 'forward');
	}
});

it.each([
	['stepp', 0, 0, 'scroll'],
	['stepp', 3, 1, 'chest'],
	['stepp', 1, 2, 'skel']
] as const)('uses the original icon fallback for %s stage %s scenario %s', (dungeon, stage, index, icon) => {
	const scenario = archive.definition(dungeon).stages[stage]!.scenarios[index];
	expect(projectMtDungeonMessageIcon(scenario)).toBe(icon);
	expect(projectMtDungeonMessageIcon({ icon, messageIcon: 'key' })).toBe('key');
	expect(projectMtDungeonMessageIcon(undefined)).toBeNull();
});

it('keeps a discovered door and the visual fog while omitting room IDs and guardian selector data', () => {
	const door = { kind: 'door', x: 3, y: 5, opened: true, orientation: 1 } as const;
	const fog = [{ x: 8, y: 9, color: 2, blur: 32 }] as const;
	const scene = {
		roomIds: [
			[1, 2],
			[0, 3]
		],
		fog,
		features: [door, { kind: 'guardian', source: 'door', x: 4, y: 7, randomSeed: 525 }]
	} as unknown as MtDungeonScene;
	const visible = projectMtDungeonScene(scene);
	expect(visible).not.toHaveProperty('roomIds');
	expect(visible.features).toEqual([door]);
	expect(visible.fog).toEqual(fog);
});

it('keeps the replay and ignores private extension fields in a stored receipt', () => {
	const saved = {
		result: false,
		history: [],
		goldEarned: 0,
		seed: 'internal',
		pendingJson: 'opaque-room',
		dungeonReturn: { leaderDinozId: 19, mapId: 'stepp_0', token: 'private' }
	} as unknown as FightResult;
	expect(JSON.parse(JSON.stringify(projectMtDungeonFightResult(saved)))).toEqual({
		result: false,
		history: [],
		goldEarned: 0,
		dungeonReturn: { leaderDinozId: 19, mapId: 'stepp_0' }
	});
});
