import { createHmac } from 'node:crypto';

import { defaultConditionKeyMaps } from '@dinorpg/core/models/conditions/defaultConditionKeyMaps.js';
import { GatherType } from '@dinorpg/core/models/enums/GatherType.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { GRID_FINISHED_GOLD_REWARD, isHarvestGatherType } from '@dinorpg/core/models/gather/gatherRewards.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { actualPlace } from '@dinorpg/core/utils/dinozUtils.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { GameLogType, Prisma } from '../../../../prisma/index.js';
import { GLOBAL } from '../../context.js';
import { updateDinoz } from '../../Dinoz/Controller/updateDinoz.controller.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { claimAnniversaryCandles, isAnniversaryMonth } from '../../Events/Service/anniversaryCandles.service.js';
import { safeCreateGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { addIngredientToInventory } from '../../Inventory/Controller/addIngredient.controller.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';
import { removeItem } from '../../Inventory/Controller/removeItem.controller.js';
import { incrementUserStat } from '../../Stats/stats.service.js';
import { addMoney } from '../../User/Controller/money.controller.js';
import { buildConditionContext } from '../../utils/conditions/buildConditionContext.js';
import { checkCondition } from '../../utils/conditions/checkCondition.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { getNumberOfGatheringTries } from '../../utils/dinoz/getNumberOfGatheringTries.js';
import { decodeGatherReward, OPENED_GATHER_CELL } from '../../utils/gather/gather.codec.js';
import { getCompiledGather } from '../../utils/gather/gather.compiler.js';
import { discoverBox, getGridSize, saveGrid } from '../../utils/gather/gather.mapper.js';
import { selectBox } from '../../utils/gather/selectBox.js';
import { getDinozGatherData } from '../Controller/getDinozGatherData.controller.js';
import { getCommonGatherInfo } from '../Controller/getGatherInfo.controller.js';
import { updateGrid } from '../Controller/updateGrid.controller.js';

type GatherWithDinozParams = {
	id: string;
};

type GatherWithDinozBody = {
	type: string;
	box: number[][];
};

const getIngredientRewardQuantity = (quantity?: number) => Math.max(1, quantity ?? 1);

const sanitizeBoxesToOpen = (boxes: number[][], grid: number[], size: number): [number, number][] => {
	if (!Array.isArray(boxes) || boxes.length === 0) {
		throw new ExpectedError(`No square selected`);
	}
	const seen = new Set<string>();
	const sanitizedBoxes: [number, number][] = [];
	for (const element of boxes) {
		if (!Array.isArray(element) || element.length !== 2) {
			throw new ExpectedError(`This coordinate is not correct : ${JSON.stringify(element)}`);
		}
		if (!element.every(coord => Number.isInteger(coord) && Number.isFinite(coord))) {
			throw new ExpectedError(`This coordinate is not correct : ${JSON.stringify(element)}`);
		}
		const [x, y] = element as [number, number];
		if (x >= size || y >= size || x < 0 || y < 0) {
			throw new ExpectedError(`This coordinate is out of the grid : ${JSON.stringify(element)}`);
		}
		const key = `${x}:${y}`;
		if (seen.has(key)) {
			throw new ExpectedError(`You cannot select the same square multiple times`);
		}
		seen.add(key);
		const index = x * size + y;
		if (grid[index] === OPENED_GATHER_CELL) {
			throw new ExpectedError(`This square is already opened`);
		}
		sanitizedBoxes.push([x, y]);
	}
	return sanitizedBoxes;
};

export async function gatherWithDinozHandler(...[req, reply]: Parameters<typeof gatherWithDinozUnlocked>) {
	return withUserGameplayTransaction(req.user.id, tx => gatherWithDinozUnlocked(req, reply, tx));
}

async function gatherWithDinozUnlocked(
	req: FastifyRequest<{ Params: GatherWithDinozParams; Body: GatherWithDinozBody }>,
	_reply: FastifyReply,
	tx?: Prisma.TransactionClient
) {
	const authed = req.user;
	const dinozId = Number(req.params.id);
	const user = await getDinozGatherData(dinozId, authed.id);
	if (!user) {
		throw new ExpectedError('userNotFound', { params: { userId: authed.id } });
	}
	const dinozData = user.dinoz.find(d => d.id === dinozId);
	if (!dinozData) {
		throw new ExpectedError('dinozNotFound', { params: { id: dinozId } });
	}
	await assertNoActiveMtDungeon(authed.id, [dinozId]);
	const place = actualPlace(dinozData);
	const availableGatherTypes = place.gathers ?? [];
	const requestedGatherAction = req.body.type.toString().toLowerCase();
	const gather = availableGatherTypes
		.map(type => getCompiledGather(type))
		.find(entry => {
			return String(entry.action).toLowerCase() === requestedGatherAction;
		});

	if (!gather) {
		throw new ExpectedError(`This type of grid doesn't exist`);
	}
	const userGrid = await getCommonGatherInfo(authed.id);
	const myGrid = userGrid.find(grid => grid.place === place.placeId && grid.type === gather.type);
	if (!myGrid) {
		throw new ExpectedError(`You don't have generated any grid.`);
	}
	if (!dinozData.gather && !gather.cost) {
		throw new ExpectedError(`Dinoz don't have action to gather`);
	}
	const conditionContext = buildConditionContext(user, dinozId, defaultConditionKeyMaps);
	if (!checkCondition(gather.condition, conditionContext)) {
		throw new ExpectedError(`Dinoz don't have the required conditions to gather at this place`);
	}
	const at = new Date();
	if (gather.type === GatherType.ANNIV && !isAnniversaryMonth(at)) {
		throw new ExpectedError('eventUnavailable');
	}
	const size = getGridSize(myGrid);
	const boxToOpen = sanitizeBoxesToOpen(req.body.box, myGrid.grid, size);
	if (boxToOpen.length > getNumberOfGatheringTries(dinozData, gather)) {
		throw new ExpectedError(`You have selected too many square`);
	}
	const db = gather.type === GatherType.DAILY || gather.type === GatherType.ANNIV ? tx : undefined;
	const gatherCost = gather.cost;
	if (gatherCost) {
		const userToken = user.items.find(item => item.itemId === gatherCost.itemId);
		if (!userToken || userToken.quantity < 1) {
			throw new ExpectedError(`You don't have the needed token to gather here.`);
		}
		if (db) {
			await db.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id}::uuid FOR NO KEY UPDATE`;
			const consumed = await db.userItems.updateMany({
				where: { userId: user.id, itemId: gatherCost.itemId, quantity: { gte: 1 } },
				data: { quantity: { decrement: 1 } }
			});
			if (consumed.count !== 1) throw new ExpectedError('notEnoughItems');
			await db.userItems.deleteMany({ where: { userId: user.id, itemId: gatherCost.itemId, quantity: 0 } });
		} else {
			await removeItem(user.id, gatherCost.itemId, 1);
		}
		await incrementUserStat(StatTracking.ITEM_USED, user.id, 1, db);
	}
	const returnGrid = discoverBox(myGrid, gather, conditionContext, ...boxToOpen);
	const nextGridState = saveGrid(myGrid, ...boxToOpen);
	await updateGrid(user.id, dinozId, myGrid.id, nextGridState, db);
	const previouslyOpened = myGrid.grid.filter(cell => cell === OPENED_GATHER_CELL).length;
	const dailyBoxes = boxToOpen.flatMap(([x, y], offset) => {
		const index = x * size + y;
		const reward = decodeGatherReward(myGrid.grid[index]);
		return reward?.kind === 'item' && reward.itemId === Item.BOX_HANDLER
			? [{ position: previouslyOpened + offset + 1, index }]
			: [];
	});
	let nextDailyBox = 0;
	for (const [index, rewardedItem] of returnGrid.rewards.item.entries()) {
		const existingItem = user.items.find(item => item.itemId === rewardedItem.id);
		if (rewardedItem.id === Item.BOX_HANDLER) {
			const { position, index: cell } = dailyBoxes[nextDailyBox++];
			// Repeating an opening after an inventory rollback cannot redraw the same cell.
			const draw =
				createHmac('sha256', GLOBAL.config.salt)
					.update(JSON.stringify([myGrid.id, cell, position, myGrid.grid]))
					.digest()
					.readUIntBE(0, 6) /
				2 ** 48;
			const box = selectBox(position, () => draw);
			const rewardedBox = user.items.find(item => item.itemId === box.itemId);
			if (rewardedBox) {
				if (rewardedBox.quantity >= box.maxQuantity) throw new ExpectedError('maxQuantityInventory');
				await addItemToInventory(user.id, rewardedBox.itemId, 1, db);
				rewardedBox.quantity += 1;
			} else {
				user.items.push(await addItemToInventory(user.id, box.itemId, 1, db));
			}
			returnGrid.rewards.item[index] = {
				id: box.itemId,
				price: box.price,
				quantity: 1,
				maxQuantity: box.maxQuantity
			};
			continue;
		}
		if (existingItem && existingItem.quantity < rewardedItem.maxQuantity) {
			await addItemToInventory(user.id, rewardedItem.id, rewardedItem.quantity, db);
			existingItem.quantity += rewardedItem.quantity;
		} else if (!existingItem) {
			user.items.push(await addItemToInventory(user.id, rewardedItem.id, rewardedItem.quantity, db));
		}
	}
	if (returnGrid.rewards.gold > 0) {
		await addMoney(user.id, returnGrid.rewards.gold, db);
	}
	const ingredientQuantityBefore = new Map<number, number>();
	for (const ingredient of returnGrid.rewards.ingredients) {
		const rewardQuantity = getIngredientRewardQuantity(ingredient.quantity);
		let ingredientToReward = user.ingredients.find(entry => entry.ingredientId === ingredient.ingredientId);
		const quantityBefore = ingredientQuantityBefore.get(ingredient.ingredientId) ?? ingredientToReward?.quantity ?? 0;
		ingredientQuantityBefore.set(ingredient.ingredientId, quantityBefore);
		let currentQuantity = ingredientToReward?.quantity ?? 0;
		for (let index = 0; index < rewardQuantity; index += 1) {
			if (ingredientToReward && ingredientToReward.quantity < ingredient.maxQuantity) {
				if (!ingredientToReward.userId) {
					throw new ExpectedError(`Ingredient ${ingredientToReward.ingredientId} doesn't belong to any player.`);
				}
				await addIngredientToInventory(ingredientToReward.userId, ingredientToReward.ingredientId, 1, db);
				currentQuantity += 1;
				ingredientToReward.quantity = currentQuantity;
				continue;
			}
			if (ingredientToReward && ingredientToReward.quantity >= ingredient.maxQuantity) {
				currentQuantity = ingredientToReward.quantity;
				continue;
			}
			ingredientToReward = await addIngredientToInventory(user.id, ingredient.ingredientId, 1, db);
			user.ingredients.push(ingredientToReward);
			currentQuantity = ingredientToReward.quantity;
		}
		const isMaxQuantity = currentQuantity >= ingredient.maxQuantity;
		const existingEntry = returnGrid.ingredientsAtMaxQuantity.find(
			entry => entry.ingredientId === ingredient.ingredientId
		);
		if (existingEntry) {
			existingEntry.quantity = currentQuantity;
			existingEntry.isMaxQuantity = isMaxQuantity;
		} else {
			returnGrid.ingredientsAtMaxQuantity.push({
				ingredientId: ingredient.ingredientId,
				quantityBefore,
				quantity: currentQuantity,
				isMaxQuantity
			});
		}
	}
	if (!gather.cost) {
		await updateDinoz(dinozId, { gather: false });
	}
	if (db && gather.type === GatherType.ANNIV) await claimAnniversaryCandles(db, user.id, at, false);

	if (nextGridState.grid.every(box => box === -1)) {
		returnGrid.isGridComplete = true;

		const isHarvestGrid = isHarvestGatherType(gather.type);
		const rewardGold = isHarvestGrid ? GRID_FINISHED_GOLD_REWARD : 0;

		if (rewardGold > 0) {
			returnGrid.gridCompletionGoldReward = rewardGold;
			await addMoney(user.id, rewardGold);
		}

		if (gather.type === GatherType.DAILY) {
			const voidSphereItem = itemList[Item.VOID_SPHERE];
			const existingItem = user.items.find(item => item.itemId === voidSphereItem.itemId);
			if (existingItem && existingItem.quantity < voidSphereItem.maxQuantity) {
				await addItemToInventory(user.id, voidSphereItem.itemId, 1, db);
				existingItem.quantity += 1;
			} else if (!existingItem) {
				user.items.push(await addItemToInventory(user.id, voidSphereItem.itemId, 1, db));
			}

			returnGrid.rewards.item.push({
				id: voidSphereItem.itemId,
				price: voidSphereItem.price,
				quantity: 1,
				maxQuantity: voidSphereItem.maxQuantity
			});
		}

		safeCreateGameLog(
			{
				type: GameLogType.GridFinished,
				userId: dinozData.user.id,
				dinozId,
				values: [],
				metadata: {
					gridId: myGrid.id,
					gatherType: myGrid.type,
					placeId: myGrid.place,
					reward: rewardGold
				}
			},
			req.log
		);
	}
	switch (gather.type) {
		case 0:
		default:
			break;
	}
	switch (gather.type) {
		case gather.type:
			break;
	}
	// Stats
	switch (gather.type) {
		case 0:
			break;
	}
	// Explicit stats mapping
	if (String(gather.action).toLowerCase() === String(req.body.type).toLowerCase()) {
		switch (String(gather.action).toLowerCase()) {
			case 'cueille':
				await incrementUserStat(StatTracking.CUEILLE, user.id, 1);
				break;
			case 'energy':
				await incrementUserStat(StatTracking.ENERGY, user.id, 1);
				break;
			case 'fish':
			case 'peche':
				await incrementUserStat(StatTracking.FISH, user.id, 1);
				break;
			case 'seek':
			case 'fouiller':
				await incrementUserStat(StatTracking.SEEK, user.id, 1);
				break;
			case 'hunt':
			case 'chasse':
				await incrementUserStat(StatTracking.CHASSE, user.id, 1);
				break;
			default:
				break;
		}
	}
	return returnGrid;
}
