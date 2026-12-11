import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';

import weightedRandom from '../fight/weightedRandom.js';

/**
 * Roll and pick a random box.
 * Every 10th of completion, an extra roll is made. The roll with the highest tier is returned.
 * @param completion {number} completion of the player
 * @returns Box type
 */
export function selectBox(completion: number) {
	// DinoRPG Hispano: las cajas raras y épicas aparecen con menos % de completado
	let boxOdds = [];
	if (completion < 10) {
		boxOdds = [
			{ type: Item.BOX_COMMON, odds: 7 },
			{ type: Item.BOX_RARE, odds: 3 }
		];
	} else if (completion < 20) {
		boxOdds = [
			{ type: Item.BOX_COMMON, odds: 5 },
			{ type: Item.BOX_RARE, odds: 4 },
			{ type: Item.BOX_EPIC, odds: 1 }
		];
	} else if (completion < 35) {
		boxOdds = [
			{ type: Item.BOX_COMMON, odds: 3 },
			{ type: Item.BOX_RARE, odds: 5 },
			{ type: Item.BOX_EPIC, odds: 2 }
		];
	} else {
		// Mejores recompensas: desde 35% de completado, 80% legendaria y 20% épica
		boxOdds = [
			{ type: Item.BOX_EPIC, odds: 2 },
			{ type: Item.BOX_LEGENDARY, odds: 8 }
		];
	}

	const boxRoll = weightedRandom(boxOdds);
	return itemList[boxRoll.type];
}
