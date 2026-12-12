import { describe, expect, it, vi } from 'vitest';

import { GameLogRetention, GameLogType, OfferStatus } from '../../../prisma/index.js';
import {
	MARKET_LOG_PURGE_BATCH,
	purgeExpiredMarketLogs,
	purgeOldGameLogs
} from '../../src/Gamelog/Controller/gamelogMaintenance.controller.js';
import { MARKET_OFFER_LOG_TYPES } from '../../src/Market/Helpers/marketFundingEvidence.helper.js';

const mocks = vi.hoisted(() => ({
	findLogs: vi.fn(),
	deleteLogs: vi.fn(),
	deleteHourly: vi.fn(),
	findOffers: vi.fn()
}));

vi.mock('../../src/prisma.js', () => ({
	prisma: {
		gameLog: { findMany: mocks.findLogs, deleteMany: mocks.deleteLogs },
		gameLogHourly: { deleteMany: mocks.deleteHourly },
		offer: { findMany: mocks.findOffers }
	}
}));

const before = new Date('2026-11-02T00:00:00.000Z');
const log = (id: number, offerId?: number | string) => ({
	id: BigInt(id),
	metadata: offerId === undefined ? {} : { offerId }
});

/** The offer lookup must use the 317E/322B predicate: open obligations or residual custody. */
const holdingWhere = (ids: number[]) => ({
	where: {
		id: { in: ids },
		OR: [
			{ status: { in: [OfferStatus.ONGOING, OfferStatus.ENDED] } },
			{ status: OfferStatus.CLAIMED, dinozId: null, dinozDetails: { not: null }, items: { some: {} } }
		]
	},
	select: { id: true }
});

describe('conditional retention of market evidence (320B / 317E)', () => {
	it('1. purges expired market logs whose offers no longer hold evidence', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 10), log(2, 11)]);
		mocks.findOffers.mockResolvedValueOnce([]);
		mocks.deleteLogs.mockResolvedValueOnce({ count: 2 });

		await expect(purgeExpiredMarketLogs(before)).resolves.toBe(2);

		expect(mocks.findLogs).toHaveBeenCalledWith({
			where: {
				retention: GameLogRetention.TEMPORARY,
				type: { in: [...MARKET_OFFER_LOG_TYPES] },
				createdAt: { lt: before }
			},
			select: { id: true, metadata: true },
			orderBy: { id: 'asc' },
			take: MARKET_LOG_PURGE_BATCH
		});
		expect(mocks.deleteLogs).toHaveBeenCalledWith({
			where: { id: { in: [1n, 2n] }, retention: GameLogRetention.TEMPORARY, createdAt: { lt: before } }
		});
	});

	it('2-4. keeps the whole evidence chain (bids, refunds through previousTopBid, settlements) of pending offers', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 20), log(2, 20), log(3, 21), log(4, 22)]);
		mocks.findOffers.mockResolvedValueOnce([{ id: 20 }, { id: 21 }]); // 20 ENDED in review, 21 ONGOING
		mocks.deleteLogs.mockResolvedValueOnce({ count: 1 });

		await purgeExpiredMarketLogs(before);

		expect(mocks.findOffers).toHaveBeenCalledWith(holdingWhere([20, 21, 22]));
		expect(mocks.deleteLogs).toHaveBeenCalledOnce();
		expect(mocks.deleteLogs.mock.calls[0][0].where.id).toEqual({ in: [4n] });
	});

	it('322B. keeps the evidence of a CLAIMED offer that still holds residual custody', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 30), log(2, 30)]);
		mocks.findOffers.mockResolvedValueOnce([{ id: 30 }]); // CLAIMED, Dinoz vanished, items still attached

		await expect(purgeExpiredMarketLogs(before)).resolves.toBe(0);

		expect(mocks.deleteLogs).not.toHaveBeenCalled();
	});

	it('5. returns to the ordinary policy once the obligation is resolved', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 40)]);
		mocks.findOffers.mockResolvedValueOnce([{ id: 40 }]);
		await purgeExpiredMarketLogs(before);
		expect(mocks.deleteLogs).not.toHaveBeenCalled();

		mocks.findLogs.mockResolvedValueOnce([log(1, 40)]);
		mocks.findOffers.mockResolvedValueOnce([]);
		mocks.deleteLogs.mockResolvedValueOnce({ count: 1 });
		await expect(purgeExpiredMarketLogs(before)).resolves.toBe(1);
	});

	it('6. leaves the retention of non-market logs exactly as before', async () => {
		mocks.deleteLogs.mockResolvedValueOnce({ count: 7 });
		mocks.findLogs.mockResolvedValueOnce([]);
		mocks.deleteHourly.mockResolvedValueOnce({ count: 3 });

		await expect(purgeOldGameLogs(new Date('2026-12-02T00:00:00.000Z'))).resolves.toEqual({
			deletedTemporaryLogs: 7,
			deletedHourlyLogs: 3
		});
		expect(mocks.deleteLogs).toHaveBeenNthCalledWith(1, {
			where: {
				retention: GameLogRetention.TEMPORARY,
				type: {
					notIn: [
						GameLogType.OfferNew,
						GameLogType.OfferBid,
						GameLogType.OfferCancelled,
						GameLogType.OfferExpired,
						GameLogType.OfferWon
					]
				},
				createdAt: { lt: before }
			}
		});
		// AUDIT logs (Player*, Admin*) are never candidates.
		expect(mocks.findLogs.mock.calls[0][0].where.retention).toBe(GameLogRetention.TEMPORARY);
	});

	it('7. protects by offer id, so deleting or resetting an account (userId set to null) releases nothing', async () => {
		mocks.findLogs.mockResolvedValueOnce([{ id: 1n, metadata: { offerId: 50, sellerId: null } }]);
		mocks.findOffers.mockResolvedValueOnce([{ id: 50 }]);

		await purgeExpiredMarketLogs(before);

		expect(mocks.deleteLogs).not.toHaveBeenCalled();
	});

	it('7b. releases the logs of an offer removed by account cleanup (its obligation was settled there)', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 51)]);
		mocks.findOffers.mockResolvedValueOnce([]); // offer row no longer exists
		mocks.deleteLogs.mockResolvedValueOnce({ count: 1 });

		await expect(purgeExpiredMarketLogs(before)).resolves.toBe(1);
	});

	it('8. an offer settled while the pass runs keeps its logs until the next pass (no early deletion)', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 60)]);
		// Snapshot taken while the offer was still ENDED; the claim commits right after.
		mocks.findOffers.mockResolvedValueOnce([{ id: 60 }]);

		await purgeExpiredMarketLogs(before);

		expect(mocks.deleteLogs).not.toHaveBeenCalled();
	});

	it('pages by id with one offer lookup per batch and no per-record queries', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1, 70), log(2, 71)]).mockResolvedValueOnce([log(3, 72)]);
		mocks.findOffers.mockResolvedValue([]);
		mocks.deleteLogs.mockResolvedValue({ count: 1 });

		await purgeExpiredMarketLogs(before, 2);

		expect(mocks.findLogs).toHaveBeenCalledTimes(2);
		expect(mocks.findLogs.mock.calls[1][0].where.id).toEqual({ gt: 2n });
		expect(mocks.findOffers).toHaveBeenCalledTimes(2);
		expect(mocks.deleteLogs).toHaveBeenCalledTimes(2);
	});

	it('lets logs without a readable offer id follow the ordinary policy without an offer lookup', async () => {
		mocks.findLogs.mockResolvedValueOnce([log(1), { id: 2n, metadata: null }]);
		mocks.deleteLogs.mockResolvedValueOnce({ count: 2 });

		await expect(purgeExpiredMarketLogs(before)).resolves.toBe(2);

		expect(mocks.findOffers).not.toHaveBeenCalled();
	});
});
