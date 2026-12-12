import { RewardEnum } from '@dinorpg/core/models/enums/Parser.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';

import { GameLogType, MoneyType } from '../../../prisma/index.js';
import { deliverDojoItem } from '../Dojo/Service/pendingDojoPrize.service.js';
import { createGameLog } from '../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../prisma.js';
import { incrementUserStat } from '../Stats/stats.service.js';

type TournamentPrize = {
	gold: number;
	items: Array<{ itemId: number; quantity: number }>;
};

// Keep the same rank thresholds and rewards as the original tournament rules.
export function getTournamentPrize(rank: number, cashPrice: number): TournamentPrize {
	if (rank === 1)
		return {
			gold: Math.floor((cashPrice * 3) / 20),
			items: [
				{ itemId: Item.TOUFUFU_BABY, quantity: 1 },
				{ itemId: Item.TOUFUFU_BABY_RARE, quantity: 1 },
				{ itemId: Item.BOX_LEGENDARY, quantity: 1 },
				{ itemId: Item.GOLDEN_NAPODINO, quantity: 2 }
			]
		};
	if (rank === 2)
		return {
			gold: Math.floor(cashPrice / 10),
			items: [
				{ itemId: Item.TOUFUFU_BABY, quantity: 1 },
				{ itemId: Item.TOUFUFU_BABY_RARE, quantity: 1 },
				{ itemId: Item.GOLDEN_NAPODINO, quantity: 1 }
			]
		};
	if (rank <= 4)
		return {
			gold: Math.floor((cashPrice * 3) / 40),
			items: [
				{ itemId: Item.TOUFUFU_BABY, quantity: 1 },
				{ itemId: Item.GOLDEN_NAPODINO, quantity: 1 }
			]
		};
	if (rank <= 8)
		return {
			gold: Math.floor(cashPrice / 25),
			items: [
				{ itemId: Item.TOUFUFU_BABY, quantity: 1 },
				{ itemId: Item.GOLDEN_NAPODINO, quantity: 1 }
			]
		};
	if (rank <= 16) return { gold: Math.floor(cashPrice / 50), items: [{ itemId: Item.TOUFUFU_BABY, quantity: 1 }] };
	if (rank <= 32) return { gold: Math.floor(cashPrice / 100), items: [] };
	if (rank <= 48) return { gold: Math.floor((cashPrice * 3) / 400), items: [] };
	return { gold: Math.floor(cashPrice / 160), items: [] };
}

type GrantTournamentPrizeInput = {
	tournamentId: string;
	userId: string;
	rank: number;
	cashPrice: number;
};

/**
 * The payment marker, inventory, wallet, epic reward, notification and gold log
 * commit together. A failed transaction leaves no marker, so retry is safe.
 * TID1 is a permanent achievement, whereas the victory counter is cumulative.
 */
export async function grantTournamentPrize(
	{ tournamentId, userId, rank, cashPrice }: GrantTournamentPrizeInput,
	prismaClient = prisma
): Promise<boolean> {
	const prize = getTournamentPrize(rank, cashPrice);

	return prismaClient.$transaction(async tx => {
		const recorded = await tx.tournamentRewardPayment.findUnique({
			where: { tournamentId_userId: { tournamentId, userId } },
			select: { rank: true }
		});
		if (recorded) return false;

		// Retained receipts outlive their parents. Only new payouts need live rows.
		// Acquire these in a fixed order and hold them until all effects commit.
		const tournament = await tx.$queryRaw<{ present: number }[]>`
			SELECT 1 AS present FROM "Tournament" WHERE id = ${tournamentId}::uuid FOR KEY SHARE
		`;
		if (!tournament.length) throw new Error('Tournament prize requires an existing tournament');
		const user = await tx.$queryRaw<{ present: number }[]>`
			SELECT 1 AS present FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE
		`;
		if (!user.length) throw new Error('Tournament prize requires an existing account');

		const marker = await tx.tournamentRewardPayment.createMany({
			data: [{ tournamentId, userId, rank }],
			skipDuplicates: true
		});
		if (marker.count === 0) return false;

		const notificationRewards: Array<{ rewardType: RewardEnum; value: number; quantity?: number }> = [];

		if (rank === 1) {
			// Count each distinct tournament victory, even if the player already owns
			// the permanent TID1 achievement. The payment marker prevents double counts.
			await incrementUserStat(StatTracking.TID1, userId, 1, tx);

			const badge = await tx.userRewards.createMany({
				data: [{ userId, rewardId: Reward.TID1 }],
				skipDuplicates: true
			});
			if (badge.count === 1) {
				notificationRewards.push({ rewardType: RewardEnum.EPIC, value: Reward.TID1 });
			}
		}

		notificationRewards.push({ rewardType: RewardEnum.GOLD, value: prize.gold });

		for (const { itemId, quantity } of prize.items) {
			if (await deliverDojoItem(tx, tournamentId, userId, 'final', itemId, quantity)) {
				notificationRewards.push({ rewardType: RewardEnum.ITEM, value: itemId, quantity });
			}
		}

		if (prize.gold !== 0) {
			const wallet = await tx.userWallet.update({
				where: { userId_type: { userId, type: MoneyType.GOLD } },
				data: { amount: { increment: prize.gold } }
			});
			await createGameLog(
				{
					type: GameLogType.GoldWon,
					userId,
					values: [String(prize.gold)],
					metadata: {
						source: 'tournament',
						tournamentId,
						rank,
						amount: prize.gold,
						wallet: MoneyType.GOLD,
						previousAmount: wallet.amount - prize.gold,
						newAmount: wallet.amount
					}
				},
				tx
			);
		}

		await tx.notification.create({
			data: {
				userId,
				type: NotificationType.NEW_REWARD,
				content: JSON.stringify(notificationRewards)
			}
		});
		return true;
	});
}
