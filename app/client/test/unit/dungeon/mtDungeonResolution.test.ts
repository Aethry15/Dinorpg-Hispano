import { expect, it } from 'vitest';

import { MT_DUNGEON_VIEW_SIZE, mtDungeonResolution } from '../../../src/components/dungeon/mtDungeonResolution.js';

it.each([
	[360, 1, 1, 360],
	[360, 2, 1, 720],
	[280, 3, 1, 840],
	[400, 1.25, 1, 500],
	[300, 2, 1.25, 750],
	[800, 4, 2, 1440],
	[0, 2, 1, 720],
	[NaN, 0, NaN, 360]
])('uses backing-buffer pixels for %s CSS px, DPR %s and zoom %s', (width, dpr, zoom, pixels) => {
	expect(Math.round(mtDungeonResolution(width, dpr, zoom) * MT_DUNGEON_VIEW_SIZE)).toBe(pixels);
});
