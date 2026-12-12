import { expect, it } from 'vitest';

import { mtDungeonMessageIconUrl } from '../../../src/components/dungeon/mtDungeonScenarioMessageIcon.js';

it.each([
	['scroll', 'item_scroll.png'],
	['chest', 'item_chest.png'],
	['skel', 'item_skel.png'],
	['gold', 'item_gold.png'],
	['key', 'item_key_01.png']
])('uses the bundled asset for %s', (icon, filename) => {
	expect(mtDungeonMessageIconUrl(icon)).toBe('/dungeon/mt/' + filename);
});

it.each(['misc', '__proto__', '../private', null, undefined])('omits a missing or unsupported icon (%s)', icon => {
	expect(mtDungeonMessageIconUrl(icon)).toBeNull();
});
