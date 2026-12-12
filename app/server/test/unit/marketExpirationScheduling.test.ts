import { describe, expect, it, vi } from 'vitest';

import { expireDueMarketOffersJob } from '../../src/jobs/handlers/expireMarketOffers.js';
import {
	getNextMarketOfferExpirationDate,
	MARKET_EXPIRATION_RECONCILIATION_MS,
	scheduleMarketExpirationAfterCommit,
	scheduleNextMarketOfferExpiration
} from '../../src/Market/Service/expireMarketOffers.service.js';

const mocks = vi.hoisted(() => ({ findNext: vi.fn(), findDue: vi.fn(), updateJob: vi.fn(), transaction: vi.fn() }));

vi.mock('../../src/prisma.js', () => ({
	prisma: {
		offer: { findFirst: mocks.findNext, findMany: mocks.findDue },
		$transaction: mocks.transaction,
		jobDefinition: { update: mocks.updateJob }
	}
}));

describe('post-commit market expiration scheduling', () => {
	it('keeps a five-minute reconciliation scheduled when no offers exist', async () => {
		const now = new Date('2026-12-02T12:00:00.000Z');
		mocks.findNext.mockResolvedValue(null);

		await expect(getNextMarketOfferExpirationDate(now)).resolves.toEqual(
			new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS)
		);
	});

	it('uses a nearer expiration precisely and otherwise wakes at the reconciliation horizon', async () => {
		const now = new Date('2026-12-02T12:00:00.000Z');
		mocks.findNext.mockResolvedValue({ endDate: new Date(now.getTime() + 30_000) });
		await expect(getNextMarketOfferExpirationDate(now)).resolves.toEqual(new Date(now.getTime() + 30_000));

		mocks.findNext.mockResolvedValue({ endDate: new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS + 1) });
		await expect(getNextMarketOfferExpirationDate(now)).resolves.toEqual(
			new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS)
		);
	});

	it('persists the next reconciliation time through the existing job definition', async () => {
		const now = new Date('2026-12-02T12:00:00.000Z');
		vi.setSystemTime(now);
		mocks.findNext.mockResolvedValue(null);
		mocks.updateJob.mockResolvedValue({});

		await expect(scheduleNextMarketOfferExpiration()).resolves.toEqual(
			new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS)
		);
		expect(mocks.updateJob).toHaveBeenCalledWith(
			expect.objectContaining({ data: { nextRunAt: new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS) } })
		);
		vi.useRealTimers();
	});

	it('logs scheduling failure without rejecting a committed operation', async () => {
		const schedule = vi.fn().mockRejectedValue(new Error('job metadata unavailable'));
		const log = { error: vi.fn() };

		await expect(scheduleMarketExpirationAfterCommit(schedule, log, 'offer_created')).resolves.toBeUndefined();

		expect(schedule).toHaveBeenCalledOnce();
		expect(log.error).toHaveBeenCalledWith(
			expect.objectContaining({ category: 'market', committedAction: 'offer_created' }),
			expect.any(String)
		);
	});

	it('does not report a scheduling failure when the next run is recorded', async () => {
		const schedule = vi.fn().mockResolvedValue(new Date('2026-12-03T12:00:00Z'));
		const log = { error: vi.fn() };

		await scheduleMarketExpirationAfterCommit(schedule, log, 'offer_bid_placed');

		expect(log.error).not.toHaveBeenCalled();
	});
});

describe('autonomous market expiration job (286B)', () => {
	it('always returns a next run, even when no offer is due or listed', async () => {
		const now = new Date('2026-12-02T12:00:00.000Z');
		vi.setSystemTime(now);
		mocks.findDue.mockResolvedValue([]);
		mocks.findNext.mockResolvedValue(null);
		const log = { info: vi.fn(), error: vi.fn() };

		await expect(expireDueMarketOffersJob(log)).resolves.toEqual({
			nextRunAt: new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS)
		});
		expect(mocks.transaction).not.toHaveBeenCalled();
		expect(log.info).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it('expires each due offer in its own locked transaction and reports the processed count', async () => {
		const now = new Date('2026-12-02T12:00:00.000Z');
		vi.setSystemTime(now);
		mocks.findDue.mockResolvedValue([{ id: 5 }, { id: 6 }]);
		mocks.findNext.mockResolvedValue(null);
		const tx = {
			offer: {
				updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
				findUnique: vi.fn().mockResolvedValue({ id: 5, dinoz: null, bids: [] }),
				update: vi.fn()
			},
			$executeRaw: vi.fn(),
			$queryRaw: vi.fn()
		};
		mocks.transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) => callback(tx));
		const log = { info: vi.fn(), error: vi.fn() };

		const result = await expireDueMarketOffersJob(log);

		expect(mocks.transaction).toHaveBeenCalledTimes(2);
		// The CAS only ends offers that are still ONGOING and due: a cancelled or already ended offer is skipped.
		expect(tx.offer.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ id: 5, status: 'ONGOING' }),
				data: { status: 'ENDED' }
			})
		);
		expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ processed: 1 }), expect.any(String));
		expect(result.nextRunAt).toEqual(new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS));
		vi.useRealTimers();
	});

	it('propagates a failure so the scheduler records it and retries on its own interval', async () => {
		mocks.findDue.mockRejectedValue(new Error('database unavailable'));
		const log = { info: vi.fn(), error: vi.fn() };

		await expect(expireDueMarketOffersJob(log)).rejects.toThrow('database unavailable');
		expect(mocks.findNext).not.toHaveBeenCalled();
	});
});
