import { decodeMtDungeon } from '@dinorpg/core/models/dungeon/dungeon.codec.js';
import { MT_DUNGEON_MAPS_ENCODED } from '@dinorpg/core/models/dungeon/dungeon.mtData.js';
import { buildMtDungeonScene } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { getDungeonSkin } from '@dinorpg/core/models/dungeon/dungeon.skins.js';
import { expect, it } from 'vitest';

import { createMtSpritePlan } from '../../../src/components/dungeon/mtOriginalSpriteCatalog.js';

it('selects the ground and wall frames of a real sewer tile in current render order', () => {
	const { structure: map } = decodeMtDungeon(MT_DUNGEON_MAPS_ENCODED['mbegin_0.xml']);
	const scene = buildMtDungeonScene({
		map,
		level: map.start.l,
		viewX: map.start.x - 4,
		viewY: map.start.y - 4,
		skin: getDungeonSkin('sewer2')!,
		noiseAt: () => 0,
		scenarioIcons: [{ kind: 'DIIcon', icon: 'scroll' }]
	});
	const tile = scene.floor.find(({ x, y }) => x === 22 && y === 35)!;
	expect(tile).toMatchObject({ frameSeed: 1772, randomDrawIndex: 0, ground: 'sewer' });
	const walls = scene.walls.filter(wall => wall.frameSeed === tile.frameSeed);
	expect(walls.map(({ part, randomDrawIndex }) => [part, randomDrawIndex])).toEqual([
		['front', 1],
		['side-left', 2],
		['corner-top-left', 3]
	]);
	const plan = createMtSpritePlan({ ...scene, floor: [tile], walls, overlays: [], features: [] });
	expect(plan.sprites.map(sprite => sprite.file)).toEqual([
		'ground_sewer_06.png',
		'front_sewer_02.png',
		'corner_sewer_01.png',
		'side_sewer_01.png'
	]);
});
