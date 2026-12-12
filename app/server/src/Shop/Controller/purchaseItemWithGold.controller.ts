import type { ShopFiche } from '@dinorpg/core/models/shop/shopFiche.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { DinozState, GameLogType, MoneyType, Prisma } from '../../../../prisma/index.js';
import { checkDinozPlace } from '../../Dinoz/Service/checkDinozPlace.service.js';
import { safeCreateGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { removeMoneyTx } from '../../User/Controller/money.controller.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { checkShopCondition } from './checkShopCondition.controller.js';

type PurchaseItemWithGoldParams = {
	userId: string;
	itemId: number;
	quantity: number;
	unitPrice: number;
	maxQuantity: number;
	/** When given, shop access is revalidated inside the locked transaction (327B). */
	shop?: ShopFiche;
};

/**
 * Decision 327B: the Dinoz presence at the shop and the shop condition can change between the
 * caller's early checks and this transaction (the Dinoz moves, is frozen, dies or is transferred
 * by a market claim; those writers hold the same account gameplay lock). They are re-read here
 * with the transaction client and the same rules (checkDinozPlace, checkShopCondition), before
 * any gold is debited. Dinoz selection mirrors getUserShopOneItemDataRequest.
 */
async function assertShopAccessTx(tx: Prisma.TransactionClient, userId: string, shop: ShopFiche) {
	const dinoz = await tx.dinoz.findMany({
		where: {
			userId,
			OR: [{ state: null }, { state: { not: { in: [DinozState.frozen, DinozState.sacrificed] } } }]
		},
		select: { placeId: true, status: { select: { statusId: true } } }
	});
	checkDinozPlace(shop, { dinoz }, shop.shopId);
	await checkShopCondition(shop, userId, tx);
}

export async function purchaseItemWithGold({
	userId,
	itemId,
	quantity,
	unitPrice,
	maxQuantity,
	shop
}: PurchaseItemWithGoldParams) {
	const totalPrice = unitPrice * quantity;
	/*
	 * Decision 321B: the purchase runs under the account gameplay lock, the same advisory lock
	 * market deliveries hold (lockMarketAccountsTx). It is taken first and inside this same
	 * transaction (never on a second connection), matching the market order (account locks,
	 * then rows), so a concurrent claim cannot add items between the capacity check and the
	 * upsert below. Prices, limits and the caller's shop checks are unchanged.
	 */
	const result = await withUserGameplayTransaction(userId, async tx => {
		if (shop) await assertShopAccessTx(tx, userId, shop);
		/*
		 * Gold is debited first.
		 *
		 * This locks the player's GOLD wallet row and therefore
		 * serializes concurrent Gold purchases for this user.
		 */
		const wallet = await removeMoneyTx(tx, userId, totalPrice);
		/*
		 * Re-read the inventory INSIDE the transaction.
		 *
		 * Do not rely on playerShopData here because another
		 * request may have modified the inventory meanwhile.
		 */
		const existingItem = await tx.userItems.findUnique({
			where: {
				itemId_userId: {
					userId,
					itemId
				}
			},
			select: {
				quantity: true
			}
		});
		const currentQuantity = existingItem?.quantity ?? 0;
		if (currentQuantity + quantity > maxQuantity) {
			throw new ExpectedError('maxQuantityInventory');
		}
		const inventoryItem = await tx.userItems.upsert({
			where: {
				itemId_userId: {
					userId,
					itemId
				}
			},
			create: {
				userId,
				itemId,
				quantity
			},
			update: {
				quantity: {
					increment: quantity
				}
			}
		});
		return {
			wallet,
			inventoryItem,
			totalPrice
		};
	});
	/*
	 * Logging stays OUTSIDE the database transaction.
	 *
	 * A failed transaction must never generate GoldLost.
	 */
	safeCreateGameLog({
		type: GameLogType.GoldLost,
		userId,
		values: [String(result.totalPrice)],
		metadata: {
			amount: result.totalPrice,
			wallet: MoneyType.GOLD,
			previousAmount: result.wallet.amount + result.totalPrice,
			newAmount: result.wallet.amount
		}
	});
	return result;
}
