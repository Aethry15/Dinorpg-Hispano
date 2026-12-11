import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';

import weightedRandom from '../fight/weightedRandom.js';

/**
 * Roll and pick a random box.
 * Every 10th of completion, an extra roll is made. The roll with the highest tier is returned.
 * @param completion {number} completion of the player
 * @returns Box type
 */
export function selectBox(completion: number, now = new Date()) {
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
	} else if (completion < 50) {
		boxOdds = [
			{ type: Item.BOX_RARE, odds: 5 },
			{ type: Item.BOX_EPIC, odds: 4 },
			{ type: Item.BOX_LEGENDARY, odds: 1 }
		];
	} else if (completion < 65) {
		boxOdds = [
			{ type: Item.BOX_RARE, odds: 3 },
			{ type: Item.BOX_EPIC, odds: 6 },
			{ type: Item.BOX_LEGENDARY, odds: 1 }
		];
	} else if (completion < 80) {
		boxOdds = [
			{ type: Item.BOX_RARE, odds: 2 },
			{ type: Item.BOX_EPIC, odds: 6 },
			{ type: Item.BOX_LEGENDARY, odds: 2 }
		];
	} else {
		// 80 a 100%
		boxOdds = [
			{ type: Item.BOX_EPIC, odds: 7 },
			{ type: Item.BOX_LEGENDARY, odds: 3 }
		];
	}

	// Mejorar recompensa en tickets: solo los viernes de 20:00 a 21:00, hora del servidor
	const isFridayRewardHour = now.getDay() === 5 && now.getHours() === 20;
	if (isFridayRewardHour && completion >= 35) {
		boxOdds = [
			{ type: Item.BOX_EPIC, odds: 2 },
			{ type: Item.BOX_LEGENDARY, odds: 8 }
		];
	}

	const boxRoll = weightedRandom(boxOdds);
	return itemList[boxRoll.type];
}
