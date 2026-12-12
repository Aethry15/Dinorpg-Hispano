import {
	getBankSavingInterestGold,
	getBankSavingInterestRateFromBps,
	getBankSavingTotalGold
} from '@dinorpg/core/models/bank/constants.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { MoneyType } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

type BankSavingData = {
	id: string;
	amount: number;
	durationDays: number;
	interestRateBps: number;
	unlockAt: Date;
	claimedAt: Date | null;
	createdAt: Date;
};

function formatBankSaving(saving: BankSavingData, now = new Date()) {
	const interestGold = getBankSavingInterestGold(saving.amount, saving.interestRateBps);
	return {
		id: saving.id,
		amount: saving.amount,
		durationDays: saving.durationDays,
		interestRateBps: saving.interestRateBps,
		interestRate: getBankSavingInterestRateFromBps(saving.interestRateBps),
		interestGold,
		totalGold: saving.amount + interestGold,
		unlockAt: saving.unlockAt.toISOString(),
		claimedAt: saving.claimedAt?.toISOString() ?? null,
		createdAt: saving.createdAt.toISOString(),
		canClaim: !saving.claimedAt && saving.unlockAt.getTime() <= now.getTime()
	};
}

export async function getBankSavings(userId: string) {
	const now = new Date();
	const savings = await prisma.bankSaving.findMany({
		where: {
			userId
		},
		orderBy: [
			{
				claimedAt: 'asc'
			},
			{
				unlockAt: 'asc'
			}
		]
	});
	return {
		savings: savings.map(saving => formatBankSaving(saving, now))
	};
}

export async function claimBankSaving(userId: string, savingId: string) {
	const now = new Date();
	return withUserGameplayTransaction(userId, async tx => {
		const saving = await tx.bankSaving.findFirst({
			where: {
				id: savingId,
				userId
			}
		});
		if (!saving) {
			throw new ExpectedError('bankSavingNotFound');
		}
		if (saving.claimedAt) {
			throw new ExpectedError('bankSavingAlreadyClaimed');
		}
		if (saving.unlockAt.getTime() > now.getTime()) {
			throw new ExpectedError('bankSavingNotReady');
		}
		const totalGold = getBankSavingTotalGold(saving.amount, saving.interestRateBps);
		const claimedSaving = await tx.bankSaving.updateMany({
			where: {
				id: saving.id,
				userId,
				claimedAt: null,
				unlockAt: {
					lte: now
				}
			},
			data: {
				claimedAt: now
			}
		});
		if (claimedSaving.count !== 1) {
			throw new ExpectedError('bankSavingAlreadyClaimed');
		}
		const claimed = await tx.bankSaving.findUniqueOrThrow({
			where: {
				id: saving.id
			}
		});
		const goldWallet = await tx.userWallet.upsert({
			where: {
				userId_type: {
					userId,
					type: MoneyType.GOLD
				}
			},
			create: {
				userId,
				type: MoneyType.GOLD,
				amount: totalGold
			},
			update: {
				amount: {
					increment: totalGold
				}
			},
			select: {
				amount: true
			}
		});
		return {
			saving: formatBankSaving(claimed, now),
			wallets: {
				gold: goldWallet.amount
			}
		};
	});
}
