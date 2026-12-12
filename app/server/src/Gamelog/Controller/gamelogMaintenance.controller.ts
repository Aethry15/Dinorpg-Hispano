import {
	GAME_LOG_AGGREGATION_LOOKBACK_DAYS,
	HOURLY_GAME_LOG_RETENTION_MONTHS,
	TEMPORARY_GAME_LOG_RETENTION_DAYS
} from '@dinorpg/core/models/gamelog/constants.js';

import { GameLogRetention, GameLogType, Prisma } from '../../../../prisma/index.js';
import {
	collectReferencedOfferIds,
	MARKET_OFFER_LOG_TYPES,
	offersHoldingMarketEvidenceWhere,
	selectPurgeableMarketLogIds
} from '../../Market/Helpers/marketFundingEvidence.helper.js';
import { prisma } from '../../prisma.js';

/** Expired market logs examined per batch (one offer lookup and at most one delete per batch). */
export const MARKET_LOG_PURGE_BATCH = 1_000;

/**
 * Decision 317E: expired TEMPORARY market logs follow the ordinary 30-day policy except while
 * their offer still holds evidence (open economic obligation, review, or residual custody; see
 * offersHoldingMarketEvidenceWhere). Batches are read by ascending id with the existing
 * (retention, createdAt) and (type, createdAt) indexes, each batch costs one offer lookup, and the
 * delete re-checks retention and age. Economic obligations only move towards resolution
 * (ONGOING -> ENDED -> CLAIMED or deleted) and a real custody (refund with residue) is created
 * from a pending ENDED offer, so a log judged purgeable is never needed evidence later; an offer
 * that settles during the pass keeps its logs until the next pass. The only false -> true
 * transition of the predicate is structural (a settled offer whose Dinoz is deleted afterwards,
 * 325B) and only extends retention.
 */
export async function purgeExpiredMarketLogs(before: Date, batchSize = MARKET_LOG_PURGE_BATCH): Promise<number> {
	let deleted = 0;
	let cursor: bigint | undefined;
	for (;;) {
		const batch = await prisma.gameLog.findMany({
			where: {
				retention: GameLogRetention.TEMPORARY,
				type: { in: [...MARKET_OFFER_LOG_TYPES] },
				createdAt: { lt: before },
				...(cursor !== undefined ? { id: { gt: cursor } } : {})
			},
			select: { id: true, metadata: true },
			orderBy: { id: 'asc' },
			take: batchSize
		});
		if (batch.length === 0) return deleted;
		cursor = batch[batch.length - 1].id;
		const referenced = collectReferencedOfferIds(batch);
		const holding =
			referenced.length > 0
				? await prisma.offer.findMany({ where: offersHoldingMarketEvidenceWhere(referenced), select: { id: true } })
				: [];
		const purgeable = selectPurgeableMarketLogIds(batch, new Set(holding.map(offer => offer.id)));
		if (purgeable.length > 0) {
			const result = await prisma.gameLog.deleteMany({
				where: { id: { in: purgeable }, retention: GameLogRetention.TEMPORARY, createdAt: { lt: before } }
			});
			deleted += result.count;
		}
		if (batch.length < batchSize) return deleted;
	}
}

function subDays(date: Date, days: number) {
	const next = new Date(date);
	next.setUTCDate(next.getUTCDate() - days);
	return next;
}

function subMonths(date: Date, months: number) {
	const next = new Date(date);
	next.setUTCMonth(next.getUTCMonth() - months);
	return next;
}

const GAME_LOG_SUM_VALUE_TYPES = [
	GameLogType.GoldWon,
	GameLogType.GoldLost,
	GameLogType.XPEarned,
	GameLogType.HPLost,
	GameLogType.ItemBought,
	GameLogType.ItemUsed,
	GameLogType.ItemUsed,
	GameLogType.IngredientSold
];

const gameLogAggregateValueSql = Prisma.sql`
	CASE
		WHEN "type"::text IN (${Prisma.join(GAME_LOG_SUM_VALUE_TYPES)})
		THEN COALESCE(
			CASE
				WHEN ("metadata" ->> 'amount') ~ '^-?[0-9]+$'
				THEN ABS(("metadata" ->> 'amount')::int)
			END,
			CASE
				WHEN COALESCE("values"[1], '') ~ '^-?[0-9]+$'
				THEN ABS("values"[1]::int)
			END,
			0
		)
		ELSE 1
	END
`;

export async function aggregateGameLogs(from: Date, to: Date) {
	await prisma.$executeRaw(
		Prisma.sql`
			INSERT INTO game_log_hourly (type, "bucketAt", total, "createdAt", "updatedAt")
			SELECT
				type,
				date_trunc('hour', "createdAt") AS "bucketAt",
				SUM(${gameLogAggregateValueSql})::int AS total,
				now(),
				now()
			FROM game_log
			WHERE "createdAt" >= ${from}
				AND "createdAt" < ${to}
			GROUP BY type, date_trunc('hour', "createdAt")
			ON CONFLICT (type, "bucketAt")
			DO UPDATE SET
				total = EXCLUDED.total,
				"updatedAt" = now()
		`
	);

	await prisma.$executeRaw(
		Prisma.sql`
			INSERT INTO game_log_daily (type, day, total, "createdAt", "updatedAt")
			SELECT
				type,
				date_trunc('day', "createdAt")::date AS day,
				SUM(${gameLogAggregateValueSql})::int AS total,
				now(),
				now()
			FROM game_log
			WHERE "createdAt" >= ${from}
				AND "createdAt" < ${to}
			GROUP BY type, date_trunc('day', "createdAt")::date
			ON CONFLICT (type, day)
			DO UPDATE SET
				total = EXCLUDED.total,
				"updatedAt" = now()
		`
	);
}

export async function purgeOldGameLogs(now = new Date()) {
	const temporaryLogsBefore = subDays(now, TEMPORARY_GAME_LOG_RETENTION_DAYS);
	const hourlyBefore = subMonths(now, HOURLY_GAME_LOG_RETENTION_MONTHS);
	// Non-market TEMPORARY logs keep the ordinary policy unchanged; market logs go through 317E.
	const deletedOrdinaryLogs = await prisma.gameLog.deleteMany({
		where: {
			retention: GameLogRetention.TEMPORARY,
			type: { notIn: [...MARKET_OFFER_LOG_TYPES] },
			createdAt: {
				lt: temporaryLogsBefore
			}
		}
	});
	const deletedMarketLogs = await purgeExpiredMarketLogs(temporaryLogsBefore);
	const deletedTemporaryLogs = { count: deletedOrdinaryLogs.count + deletedMarketLogs };
	const deletedHourlyLogs = await prisma.gameLogHourly.deleteMany({
		where: {
			bucketAt: {
				lt: hourlyBefore
			}
		}
	});
	return {
		deletedTemporaryLogs: deletedTemporaryLogs.count,
		deletedHourlyLogs: deletedHourlyLogs.count
	};
}

export async function runGameLogMaintenance(now = new Date()) {
	const from = subDays(now, GAME_LOG_AGGREGATION_LOOKBACK_DAYS);
	const to = now;
	await aggregateGameLogs(from, to);
	const purge = await purgeOldGameLogs(now);
	return {
		aggregatedFrom: from,
		aggregatedTo: to,
		...purge
	};
}
