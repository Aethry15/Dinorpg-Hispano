import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';

import weightedRandom from '../fight/weightedRandom.js';

const types = [Item.BOX_COMMON, Item.BOX_RARE, Item.BOX_EPIC, Item.BOX_LEGENDARY];
const oddsBySection = [
	[60, 35, 5, 0],
	[35, 45, 18, 2],
	[20, 45, 30, 5],
	[5, 35, 47, 13]
];

export function selectBox(openingPosition: number, rng: () => number = Math.random) {
	if (!Number.isInteger(openingPosition) || openingPosition < 1 || openingPosition > 36) {
		throw new RangeError('Invalid daily board opening position');
	}
	const odds = oddsBySection[Math.floor((openingPosition - 1) / 9)];
	const box = weightedRandom(
		types.map((type, index) => ({ type, odds: odds[index] })),
		rng
	);
	return itemList[box.type];
}
