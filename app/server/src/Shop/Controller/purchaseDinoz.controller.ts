import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { getRace } from '@dinorpg/core/utils/dinozUtils.js';

import { GameLogType, MoneyType } from '../../../../prisma/index.js';
import { safeCreateGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../prisma.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { assertDinozShopCapacity, registerPurchasedDinoz } from './registerPurchasedDinoz.js';

type PurchaseDinozParams = {
	userId: string;
	shopDinozId: number;
};

export async function purchaseDinoz({ userId, shopDinozId }: PurchaseDinozParams) {
	const result = await prisma.$transaction(
		async tx => {
			await lockUserGameplayTransaction(tx, userId);
			/*
			 * Read the selected shop Dinoz.
			 */
			const shopDinoz = await tx.userDinozShop.findUnique({
				where: {
					id: shopDinozId
				},
				select: {
					id: true,
					userId: true,
					raceId: true,
					display: true
				}
			});
			if (!shopDinoz) {
				throw new ExpectedError('dinozNotFound');
			}
			if (shopDinoz.userId !== userId) {
				throw new ExpectedError(`Dinoz ${shopDinozId} doesn't belong to your account`);
			}
			const race = getRace(shopDinoz.raceId);
			/*
			 * Atomic Gold debit.
			 *
			 * This also serializes concurrent Dinoz purchases
			 * made by the same player.
			 */
			const removedGold = await tx.userWallet.updateMany({
				where: {
					userId,
					type: MoneyType.GOLD,
					amount: {
						gte: race.price
					}
				},
				data: {
					amount: {
						decrement: race.price
					}
				}
			});
			if (removedGold.count !== 1) {
				throw new ExpectedError('notEnoughMoney');
			}
			/*
			 * Re-check the Dinoz capacity INSIDE the transaction.
			 *
			 * A check performed before the transaction would be
			 * vulnerable to concurrent purchases.
			 */
			await assertDinozShopCapacity(tx, userId);
			/*
			 * Claim this specific shop entry.
			 *
			 * If another transaction already purchased a Dinoz
			 * and cleared the shop, count will be 0 and the Gold
			 * debit above is rolled back.
			 */
			const claimedShopDinoz = await tx.userDinozShop.deleteMany({
				where: {
					id: shopDinozId,
					userId
				}
			});
			if (claimedShopDinoz.count !== 1) {
				throw new ExpectedError('dinozNotFound');
			}
			/*
			 * Buying one Dinoz refreshes the complete shop.
			 */
			await tx.userDinozShop.deleteMany({
				where: {
					userId
				}
			});
			const dinozCreated = await registerPurchasedDinoz(tx, userId, race, shopDinoz.display);
			const wallet = await tx.userWallet.findUniqueOrThrow({
				where: {
					userId_type: {
						userId,
						type: MoneyType.GOLD
					}
				}
			});
			return {
				dinozCreated,
				price: race.price,
				wallet
			};
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
	/*
	 * Logs only AFTER COMMIT.
	 */
	safeCreateGameLog({
		type: GameLogType.GoldLost,
		userId,
		values: [String(result.price)],
		metadata: {
			amount: result.price,
			wallet: MoneyType.GOLD,
			previousAmount: result.wallet.amount + result.price,
			newAmount: result.wallet.amount
		}
	});
	safeCreateGameLog({
		type: GameLogType.CreateDinoz,
		userId,
		dinozId: result.dinozCreated.id,
		dinozNameSnapshot: result.dinozCreated.name,
		metadata: {
			raceId: result.dinozCreated.raceId,
			display: result.dinozCreated.display,
			level: result.dinozCreated.level
		}
	});
	return result.dinozCreated;
}
