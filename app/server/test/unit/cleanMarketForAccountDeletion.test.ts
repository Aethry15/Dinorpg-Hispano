import { describe, expect, it, vi } from 'vitest';

import { OfferStatus, type Prisma } from '../../../prisma/index.js';
import {
	type AccountMarketCleanupSnapshot,
	assertNoPendingMarketPurchaseForResetTx,
	cleanMarketForAccountDeletionTx,
	lockMarketAccountCleanupTx
} from '../../src/Market/Helpers/cleanMarketForAccountDeletion.helper.js';

vi.mock('../../src/prisma.js', () => ({ prisma: { offer: { findMany: vi.fn() } } }));

function snapshot(value: unknown): AccountMarketCleanupSnapshot {
	return value as AccountMarketCleanupSnapshot;
}

describe('market cleanup for account deletion/reset', () => {
	it('locks all participant accounts before sorted offers and then rechecks the snapshot', async () => {
		const offer = {
			id: 21,
			status: OfferStatus.ONGOING,
			endDate: new Date('2099-01-01T00:00:00Z'),
			sellerId: 'seller',
			bids: [{ id: 1, userId: 'buyer', value: 5 }]
		};
		const events: string[] = [];
		const executeRaw = vi.fn(async (strings: TemplateStringsArray, key: unknown) => {
			events.push(String(key));
			return 1;
		});
		const findMany = vi.fn(async () => [offer]);
		const tx = { $executeRaw: executeRaw, offer: { findMany } } as unknown as Prisma.TransactionClient;

		const locked = await lockMarketAccountCleanupTx(tx, 'seller', snapshot([offer]));

		expect(locked).toEqual([offer]);
		expect(events).toEqual(['gameplay:buyer', 'gameplay:seller', '21']);
		expect(findMany).toHaveBeenCalledOnce();
	});

	it('aborts if the offer participants changed before the protected read', async () => {
		const provisional = {
			id: 21,
			status: OfferStatus.ONGOING,
			endDate: new Date('2099-01-01T00:00:00Z'),
			sellerId: 'seller',
			bids: [{ id: 1, userId: 'old-buyer', value: 5 }]
		};
		const current = { ...provisional, bids: [{ id: 2, userId: 'new-buyer', value: 7 }] };
		const tx = {
			$executeRaw: vi.fn(async () => 1),
			offer: { findMany: vi.fn().mockResolvedValue([current]) }
		} as unknown as Prisma.TransactionClient;

		await expect(lockMarketAccountCleanupTx(tx, 'seller', snapshot([provisional]))).rejects.toThrow('invalidOffer');
	});

	it('refunds only the currently funded top bid before deleting the seller offer', async () => {
		const updateMany = vi.fn().mockResolvedValue({ count: 1 });
		const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
		const tx = {
			user: { findUnique: vi.fn().mockResolvedValue({ id: 'winner' }) },
			userWallet: { updateMany },
			offer: { deleteMany }
		} as unknown as Prisma.TransactionClient;
		const offers = snapshot([
			{
				id: 30,
				status: OfferStatus.ENDED,
				sellerId: 'seller',
				bids: [
					{ id: 2, userId: 'winner', value: 14 },
					{ id: 1, userId: 'previous-bidder', value: 9 }
				]
			}
		]);

		await cleanMarketForAccountDeletionTx(tx, 'seller', offers, 'delete');

		expect(updateMany).toHaveBeenCalledOnce();
		expect(updateMany.mock.calls[0][0]).toMatchObject({
			where: { userId: 'winner', type: 'TREASURE_TICKET' },
			data: { amount: { increment: 14 } }
		});
		expect(deleteMany).toHaveBeenCalledWith({ where: { id: 30, sellerId: 'seller', status: OfferStatus.ENDED } });
	});

	it('invalidates every active bid when the disappearing account is the funded top bidder', async () => {
		const bidDeleteMany = vi.fn().mockResolvedValue({ count: 3 });
		const tx = { offerBid: { deleteMany: bidDeleteMany } } as unknown as Prisma.TransactionClient;
		const offers = snapshot([
			{
				id: 31,
				status: OfferStatus.ONGOING,
				sellerId: 'seller',
				bids: [
					{ id: 3, userId: 'departing', value: 16 },
					{ id: 2, userId: 'already-refunded', value: 12 },
					{ id: 1, userId: 'older', value: 8 }
				]
			}
		]);

		await cleanMarketForAccountDeletionTx(tx, 'departing', offers, 'reset');

		expect(bidDeleteMany).toHaveBeenCalledWith({ where: { offerId: 31 } });
	});

	it('rejects reset when the account won an ended offer', async () => {
		const tx = {
			offerBid: { deleteMany: vi.fn() },
			userWallet: { updateMany: vi.fn() }
		} as unknown as Prisma.TransactionClient;
		const offers = snapshot([
			{
				id: 32,
				status: OfferStatus.ENDED,
				sellerId: 'seller',
				bids: [{ id: 4, userId: 'resetting-winner', value: 17 }]
			}
		]);

		expect(() => assertNoPendingMarketPurchaseForResetTx('resetting-winner', offers, new Date())).toThrow(
			'pendingMarketPurchaseBeforeReset'
		);

		expect(tx.offerBid.deleteMany).not.toHaveBeenCalled();
		expect(tx.userWallet.updateMany).not.toHaveBeenCalled();
	});

	it('rejects reset for the funded top bidder of a due ongoing offer but permits a future offer', async () => {
		const now = new Date('2026-12-02T12:00:00Z');
		const due = snapshot([
			{
				id: 40,
				status: OfferStatus.ONGOING,
				endDate: new Date(now.getTime()),
				sellerId: 'seller',
				bids: [{ id: 1, userId: 'winner', value: 8 }]
			}
		]);
		const future = snapshot([{ ...due[0]!, endDate: new Date(now.getTime() + 1) }]);

		expect(() => assertNoPendingMarketPurchaseForResetTx('winner', due, now)).toThrow(
			'pendingMarketPurchaseBeforeReset'
		);
		expect(() => assertNoPendingMarketPurchaseForResetTx('winner', future, now)).not.toThrow();
	});

	it('does not block reset for a historical bidder or claimed offer', async () => {
		const now = new Date();
		const offers = snapshot([
			{
				id: 41,
				status: OfferStatus.ENDED,
				endDate: new Date(0),
				sellerId: 'seller',
				bids: [
					{ id: 1, userId: 'winner', value: 8 },
					{ id: 2, userId: 'old', value: 4 }
				]
			},
			{
				id: 42,
				status: OfferStatus.CLAIMED,
				endDate: new Date(0),
				sellerId: 'seller',
				bids: [{ id: 3, userId: 'old', value: 8 }]
			}
		]);
		expect(() => assertNoPendingMarketPurchaseForResetTx('old', offers, now)).not.toThrow();
	});
});
