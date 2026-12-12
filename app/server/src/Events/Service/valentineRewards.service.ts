import { Item } from '@dinorpg/core/models/items/itemList.js';

const consumables = [
	{ itemId: Item.POTION_IRMA, quantity: 5, weight: 8 },
	{ itemId: Item.POTION_ANGEL, quantity: 1, weight: 4 },
	{ itemId: Item.CLOUD_BURGER, quantity: 1, weight: 3 },
	{ itemId: Item.PORTABLE_LOVE, quantity: 1, weight: 3 },
	{ itemId: Item.MEAT_PIE, quantity: 2, weight: 2 }
];

export function drawValentineRewards(rng: () => number = Math.random): Array<{ itemId: Item; quantity: number }> {
	let roll = rng() * 100;
	const item = consumables.find(({ weight }) => {
		roll -= weight;
		return roll < 0;
	});
	const rewards = item ? [{ itemId: item.itemId, quantity: item.quantity }] : [];
	if (rng() < 0.005) rewards.push({ itemId: Item.QUETZU_EGG_RARE, quantity: 1 });
	return rewards;
}
