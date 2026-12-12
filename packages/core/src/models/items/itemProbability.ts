/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/core/src/models/item/itemProbability.mts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors on 2026-02-15.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { RewardEnum } from '../enums/Parser.js';
import { BoxOpening, BoxType } from './boxOpening.js';
import { Item, itemList } from './itemList.js';

export const boxProbabilities: BoxOpening[] = [
	{
		boxType: BoxType.COMMON,
		items: [
			{ item: itemList[Item.POTION_IRMA], quantity: 15, odds: 3 },
			{ item: itemList[Item.POTION_ANGEL], quantity: 2, odds: 2 },
			{ item: itemList[Item.CLOUD_BURGER], quantity: 5, odds: 3 },
			{ item: itemList[Item.MEAT_PIE], quantity: 2, odds: 3 },
			{ item: itemList[Item.HOT_BREAD], quantity: 2, odds: 1 },
			{ item: itemList[Item.FIGHT_RATION], quantity: 2, odds: 2 }
		]
	},
	{
		boxType: BoxType.RARE,
		items: [
			{ item: itemList[Item.POTION_IRMA], quantity: 30, odds: 10179 },
			{ item: itemList[Item.MEAT_PIE], quantity: 5, odds: 10179 },
			{ item: itemList[Item.HOT_BREAD], quantity: 4, odds: 6786 },
			{ item: itemList[Item.TIK_BRACELET], quantity: 1, odds: 3393 },
			{ item: itemList[Item.MOUEFFE_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.PIGMOU_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.WINKS_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.PLANAILLE_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.CASTIVORE_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.NUAGOZ_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.SIRAIN_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.GORILLOZ_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.WANWAN_EGG], quantity: 1, odds: 6307 },
			{ item: itemList[Item.KABUKI_EGG], quantity: 1, odds: 2700 }
		]
	},
	{
		boxType: BoxType.EPIC,
		items: [
			{ item: itemList[Item.MOUEFFE_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.PIGMOU_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.WINKS_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.PLANAILLE_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.CASTIVORE_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.NUAGOZ_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.SIRAIN_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.GORILLOZ_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.WANWAN_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.ROCKY_EGG_RARE], quantity: 1, odds: 4 },
			{ item: itemList[Item.TIK_BRACELET], quantity: 1, odds: 5 },
			{ item: itemList[Item.ELIXIR], quantity: 5, odds: 10 },
			{ item: itemList[Item.FIRE_SPHERE], quantity: 1, odds: 3 },
			{ item: itemList[Item.WOOD_SPHERE], quantity: 1, odds: 3 },
			{ item: itemList[Item.WATER_SPHERE], quantity: 1, odds: 3 },
			{ item: itemList[Item.LIGHTNING_SPHERE], quantity: 1, odds: 3 },
			{ item: itemList[Item.AIR_SPHERE], quantity: 1, odds: 3 },
			{ item: itemList[Item.FEROSS_EGG], quantity: 1, odds: 5 },
			{ item: itemList[Item.KABUKI_EGG], quantity: 1, odds: 5 },
			{ item: itemList[Item.MAHAMUTI_EGG], quantity: 1, odds: 5 },
			{ item: itemList[Item.SOUFFLET_EGG], quantity: 1, odds: 5 },
			{ item: itemList[Item.SMOG_EGG], quantity: 1, odds: 5 },
			{ item: itemList[Item.SANTAZ_EGG], quantity: 1, odds: 5 }
		]
	},
	{
		boxType: BoxType.LEGENDARY,
		items: [
			{ item: itemList[Item.FIRE_SPHERE], quantity: 3, odds: 3 },
			{ item: itemList[Item.WOOD_SPHERE], quantity: 3, odds: 3 },
			{ item: itemList[Item.WATER_SPHERE], quantity: 3, odds: 3 },
			{ item: itemList[Item.LIGHTNING_SPHERE], quantity: 3, odds: 3 },
			{ item: itemList[Item.AIR_SPHERE], quantity: 3, odds: 3 },
			{ item: itemList[Item.GOLDEN_NAPODINO], quantity: 1, odds: 5 },
			{ rewardType: RewardEnum.TREASURE_TICKET, quantity: 100, odds: 10 },
			{ item: itemList[Item.FEROSS_EGG_RARE], quantity: 1, odds: 14 },
			{ item: itemList[Item.RARE_MAHAMUTI_EGG], quantity: 1, odds: 14 },
			{ item: itemList[Item.SANTAZ_EGG_RARE], quantity: 1, odds: 14 },
			{ item: itemList[Item.SMOG_EGG], quantity: 1, odds: 14 },
			{ item: itemList[Item.SOUFFLET_EGG], quantity: 1, odds: 14 }
		]
	}
];
