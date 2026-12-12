import { BANK_BUY_GOLD, BANK_REDEEM_GOLD } from '@dinorpg/core/models/bank/constants.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { MoneyType, type Prisma } from '../../../../prisma/index.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

const WEEKLY_LIMIT = 50;
const MAX_WALLET_AMOUNT = 2_147_483_647;
type Direction = 'BUY' | 'REDEEM';

export const bankPrices = { buyGold: BANK_BUY_GOLD, redeemGold: BANK_REDEEM_GOLD };

export function getBankWeekStartUtc(at: Date) {
	const monday = new Date(at);
	monday.setUTCHours(0, 0, 0, 0);
	monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
	return monday;
}

async function currentBankWallets(tx: Prisma.TransactionClient, userId: string) {
	const wallets = await tx.userWallet.findMany({
		where: { userId, type: { in: [MoneyType.GOLD, MoneyType.TREASURE_TICKET] } },
		select: { type: true, amount: true }
	});
	return {
		gold: wallets.find(wallet => wallet.type === MoneyType.GOLD)?.amount ?? 0,
		treasureTicket: wallets.find(wallet => wallet.type === MoneyType.TREASURE_TICKET)?.amount ?? 0
	};
}

export async function exchangeTreasureTickets(
	accountId: string,
	operationId: string,
	direction: Direction,
	quantity: number
) {
	if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_WALLET_AMOUNT) {
		throw new ExpectedError('wrongQuantity');
	}
	return withUserGameplayTransaction(accountId, async tx => {
		const previous = await tx.bankExchangeReceipt.findUnique({
			where: { accountId_operationId: { accountId, operationId } }
		});
		if (!(await tx.user.findUnique({ where: { id: accountId }, select: { id: true } }))) {
			throw new ExpectedError('userNotFound');
		}
		if (previous) {
			if (previous.direction !== direction || previous.quantity !== quantity) {
				throw new ExpectedError('bankExchangeConflict', { statusCode: 409 });
			}
			return { wallets: await currentBankWallets(tx, accountId) };
		}

		const [{ now: confirmedAt }] = await tx.$queryRaw<{ now: Date }[]>`
			SELECT date_trunc('milliseconds', clock_timestamp()) AS now
		`;
		const buying = direction === 'BUY';
		const weekStartUtc = buying ? getBankWeekStartUtc(confirmedAt) : null;
		if (weekStartUtc) {
			const [{ used }] = await tx.$queryRaw<{ used: number }[]>`
				SELECT COALESCE(SUM("quantity"), 0)::int AS used
				FROM "BankExchangeReceipt"
				WHERE "accountId" = ${accountId}::uuid AND "direction" = 'BUY'
					AND "weekStartUtc" = ${weekStartUtc.toISOString()}::timestamptz
			`;
			if (used + quantity > WEEKLY_LIMIT) {
				throw new ExpectedError('bankWeeklyPurchaseLimit');
			}
		}

		const unitGold = buying ? BANK_BUY_GOLD : BANK_REDEEM_GOLD;
		const gold = quantity * unitGold;
		if (gold > MAX_WALLET_AMOUNT) throw new ExpectedError('wrongQuantity');
		const debitType = buying ? MoneyType.GOLD : MoneyType.TREASURE_TICKET;
		const creditType = buying ? MoneyType.TREASURE_TICKET : MoneyType.GOLD;
		const debit = buying ? gold : quantity;
		const credit = buying ? quantity : gold;

		const removed = await tx.userWallet.updateMany({
			where: { userId: accountId, type: debitType, amount: { gte: debit } },
			data: { amount: { decrement: debit } }
		});
		if (removed.count !== 1) throw new ExpectedError(buying ? 'notEnoughGold' : 'notEnoughTreasureTicket');
		await tx.userWallet.createMany({
			data: [{ userId: accountId, type: creditType, amount: 0 }],
			skipDuplicates: true
		});
		const added = await tx.userWallet.updateMany({
			where: { userId: accountId, type: creditType, amount: { lte: MAX_WALLET_AMOUNT - credit } },
			data: { amount: { increment: credit } }
		});
		if (added.count !== 1) throw new ExpectedError('bankWalletLimit');

		// The adapter can encode Date parameters without an offset. Keep the UTC boundary
		// explicit for timestamptz in every database session timezone.
		await tx.$executeRaw`
			INSERT INTO "BankExchangeReceipt" (
				"accountId", "operationId", "direction", "quantity", "weekStartUtc",
				"confirmedAt", "unitGold", "goldDelta", "ticketDelta"
			) VALUES (
				${accountId}::uuid, ${operationId}::uuid, ${direction}, ${quantity},
				${weekStartUtc?.toISOString() ?? null}::timestamptz, ${confirmedAt.toISOString()}::timestamptz,
				${unitGold}, ${buying ? -gold : gold}, ${buying ? quantity : -quantity}
			)
		`;
		return { wallets: await currentBankWallets(tx, accountId) };
	});
}
