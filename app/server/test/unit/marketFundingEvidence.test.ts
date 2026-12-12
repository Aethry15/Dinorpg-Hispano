import { describe, expect, it, vi } from 'vitest';

import { GameLogType, MoneyType, OfferStatus } from '../../../prisma/index.js';
import {
	collectReferencedOfferIds,
	evaluateLegacyFundingEvidence,
	evaluateLegacyFundingEvidenceTx,
	MARKET_OFFER_LOG_TYPES,
	offersHoldingMarketEvidenceWhere,
	PENDING_OFFER_STATUSES,
	readOfferIdFromLogMetadata,
	selectPurgeableMarketLogIds
} from '../../src/Market/Helpers/marketFundingEvidence.helper.js';

const winner = 'winner-account';
const bid = { id: 901, userId: winner, value: 4 };
const bidAt = new Date('2026-11-01T10:00:00.000Z');

function bidLog(overrides: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) {
	return {
		type: GameLogType.OfferBid,
		userId: winner,
		values: [],
		createdAt: bidAt,
		metadata: {
			offerId: 73,
			bidId: 901,
			value: 4,
			currency: MoneyType.TREASURE_TICKET,
			previousTopBid: null,
			...metadata
		},
		...overrides
	};
}

function evaluate(offerLogs: unknown[], adminWalletLogs: unknown[] = [], currentBid: typeof bid | null = bid) {
	return evaluateLegacyFundingEvidence({
		offerId: 73,
		bid: currentBid,
		offerLogs: offerLogs as never,
		adminWalletLogs: adminWalletLogs as never
	});
}

describe('legacy funding evidence (316B)', () => {
	it('accepts an exact, uncontradicted bid log', () => {
		expect(evaluate([bidLog()])).toEqual({ status: 'funded' });
	});

	it('accepts the exact log among earlier, legitimately refunded bids of other users', () => {
		const earlier = bidLog({ userId: 'early-bidder' }, { bidId: 880, value: 2 });
		const winning = bidLog({}, { previousTopBid: { userId: 'early-bidder', value: 2 } });
		expect(evaluate([earlier, winning])).toEqual({ status: 'funded' });
	});

	it('never treats a missing log as proof in either direction: it requests review', () => {
		expect(evaluate([])).toEqual({ status: 'review', reason: 'missingBidLog' });
	});

	it('requires a winning bid with an identified participant', () => {
		expect(evaluate([bidLog()], [], null)).toEqual({ status: 'review', reason: 'missingWinningBid' });
		expect(evaluate([bidLog()], [], { ...bid, userId: null as never })).toEqual({
			status: 'review',
			reason: 'missingWinningBid'
		});
	});

	it.each([
		['offer', {}, { offerId: 74 }],
		['bid id', {}, { bidId: 902 }],
		['amount', {}, { value: 5 }],
		['currency', {}, { currency: MoneyType.GOLD }],
		['participant', { userId: 'someone-else' }, {}],
		['log type', { type: GameLogType.OfferNew }, {}]
	])('rejects a log whose %s does not match exactly', (_label, overrides, metadata) => {
		expect(evaluate([bidLog(overrides, metadata)])).toEqual({ status: 'review', reason: 'missingBidLog' });
	});

	it('accepts numeric identifiers serialized as strings', () => {
		expect(evaluate([bidLog({}, { offerId: '73', bidId: '901', value: '4' })])).toEqual({ status: 'funded' });
	});

	it('flags duplicated evidence for the same bid', () => {
		expect(evaluate([bidLog(), bidLog()])).toEqual({ status: 'review', reason: 'ambiguousBidLog' });
	});

	it('detects a later bid that recorded the winner as a refunded previous top bid', () => {
		const later = bidLog(
			{ userId: 'outbidder' },
			{ bidId: 950, value: 6, previousTopBid: { userId: winner, value: 4 } }
		);
		expect(evaluate([bidLog(), later])).toEqual({ status: 'review', reason: 'bidSuperseded' });
	});

	it.each([GameLogType.OfferWon, GameLogType.OfferCancelled])('detects a previous %s record of the offer', type => {
		const settlement = { type, userId: winner, values: [], createdAt: bidAt, metadata: { offerId: 73 } };
		expect(evaluate([bidLog(), settlement])).toEqual({ status: 'review', reason: 'priorSettlement' });
	});

	describe('administrative wallet adjustments', () => {
		const adminLog = (overrides: Record<string, unknown>) => ({
			type: GameLogType.AdminAddMoney,
			userId: winner,
			values: [winner, MoneyType.TREASURE_TICKET, '4'],
			createdAt: new Date('2026-11-02T10:00:00.000Z'),
			metadata: { section: 'wallet', payload: { type: MoneyType.TREASURE_TICKET, amount: 4 } },
			...overrides
		});

		it('requests review for a ticket adjustment of the winner after the bid', () => {
			expect(evaluate([bidLog()], [adminLog({})])).toEqual({ status: 'review', reason: 'adminWalletAdjustment' });
			expect(evaluate([bidLog()], [adminLog({ type: GameLogType.AdminRemoveMoney })])).toEqual({
				status: 'review',
				reason: 'adminWalletAdjustment'
			});
		});

		it('treats an adjustment without a readable currency as a possible ticket refund', () => {
			expect(evaluate([bidLog()], [adminLog({ values: [], metadata: null })])).toEqual({
				status: 'review',
				reason: 'adminWalletAdjustment'
			});
		});

		it('ignores adjustments before the bid, of another currency, or of another account', () => {
			expect(evaluate([bidLog()], [adminLog({ createdAt: new Date('2026-10-01T00:00:00.000Z') })])).toEqual({
				status: 'funded'
			});
			expect(
				evaluate(
					[bidLog()],
					[adminLog({ values: [winner, MoneyType.GOLD, '9'], metadata: { payload: { type: MoneyType.GOLD } } })]
				)
			).toEqual({ status: 'funded' });
			expect(evaluate([bidLog()], [adminLog({ userId: 'other' })])).toEqual({ status: 'funded' });
		});
	});

	it('reads offer logs by metadata.offerId and the winner admin wallet logs with the given client', async () => {
		const findMany = vi.fn().mockResolvedValueOnce([bidLog()]).mockResolvedValueOnce([]);

		await expect(evaluateLegacyFundingEvidenceTx({ gameLog: { findMany } } as never, 73, bid)).resolves.toEqual({
			status: 'funded'
		});

		expect(findMany).toHaveBeenNthCalledWith(1, {
			where: { type: { in: [...MARKET_OFFER_LOG_TYPES] }, metadata: { path: ['offerId'], equals: 73 } },
			select: expect.any(Object)
		});
		expect(findMany).toHaveBeenNthCalledWith(2, {
			where: { type: { in: [GameLogType.AdminAddMoney, GameLogType.AdminRemoveMoney] }, userId: winner },
			select: expect.any(Object)
		});
	});

	it('does not query anything when the winning bid has no participant', async () => {
		const findMany = vi.fn();
		await expect(evaluateLegacyFundingEvidenceTx({ gameLog: { findMany } } as never, 73, null)).resolves.toEqual({
			status: 'review',
			reason: 'missingWinningBid'
		});
		expect(findMany).not.toHaveBeenCalled();
	});
});

describe('conditional retention of market evidence (317E, selection logic)', () => {
	const log = (id: number, offerId: unknown) => ({
		id: BigInt(id),
		metadata: offerId === undefined ? {} : { offerId }
	});

	it('protects open obligations and residual custody of vanished-Dinoz offers (322B)', () => {
		expect(offersHoldingMarketEvidenceWhere([3, 9])).toEqual({
			id: { in: [3, 9] },
			OR: [
				{ status: { in: [OfferStatus.ONGOING, OfferStatus.ENDED] } },
				{ status: OfferStatus.CLAIMED, dinozId: null, dinozDetails: { not: null }, items: { some: {} } }
			]
		});
	});

	it('treats only ONGOING and ENDED offers as open obligations', () => {
		expect([...PENDING_OFFER_STATUSES]).toEqual([OfferStatus.ONGOING, OfferStatus.ENDED]);
	});

	it('purges expired logs of resolved or deleted offers (ordinary policy)', () => {
		expect(selectPurgeableMarketLogIds([log(1, 10), log(2, 11)], new Set())).toEqual([1n, 2n]);
	});

	it('keeps every log of a pending offer, not only the winning bid', () => {
		const chain = [log(1, 20), log(2, 20), log(3, 20), log(4, 21)];
		expect(selectPurgeableMarketLogIds(chain, new Set([20]))).toEqual([4n]);
	});

	it('keeps evidence of offers held ENDED for review and releases it once they are CLAIMED', () => {
		const logs = [log(1, 30), log(2, 30)];
		expect(selectPurgeableMarketLogIds(logs, new Set([30]))).toEqual([]);
		expect(selectPurgeableMarketLogIds(logs, new Set())).toEqual([1n, 2n]);
	});

	it('lets logs without a readable offer id follow the ordinary policy', () => {
		expect(
			selectPurgeableMarketLogIds([log(1, undefined), log(2, 'x'), { id: 3n, metadata: null }], new Set([1]))
		).toEqual([1n, 2n, 3n]);
	});

	it('collects each referenced offer once, in ascending order', () => {
		expect(collectReferencedOfferIds([log(1, 9), log(2, '3'), log(3, 9), log(4, undefined)])).toEqual([3, 9]);
		expect(readOfferIdFromLogMetadata({ offerId: 1.5 })).toBeNull();
		expect(readOfferIdFromLogMetadata([1, 2] as never)).toBeNull();
	});
});
