import { GameLogType, MoneyType, OfferStatus, Prisma } from '../../../../prisma/index.js';

/**
 * Decision 316B / 282B: evidence for the legacy recoveries of 280B (sellerless offer)
 * and 281B (missing advertised Dinoz).
 *
 * The winning OfferBid row alone is not sufficient evidence: OfferBid rows carry no
 * timestamp and the OfferBid GameLog is TEMPORARY (30 days). A legacy recovery is only
 * allowed when the transactional bid log still exists, matches the bid exactly, and no
 * retained record contradicts it. Anything else keeps the offer ENDED for review (283B).
 * The absence of a log is never read as proof of absence of payment.
 */

/** GameLog types written by the market and keyed by `metadata.offerId`. */
export const MARKET_OFFER_LOG_TYPES = [
	GameLogType.OfferNew,
	GameLogType.OfferBid,
	GameLogType.OfferCancelled,
	GameLogType.OfferExpired,
	GameLogType.OfferWon
] as const;

/** Log types that, when attached to the offer, show a previous settlement, delivery or refund. */
const SETTLEMENT_LOG_TYPES = new Set<GameLogType>([GameLogType.OfferWon, GameLogType.OfferCancelled]);

/** Retained (AUDIT) administrative wallet adjustments that may have refunded a bid by hand. */
export const ADMIN_WALLET_LOG_TYPES = [GameLogType.AdminAddMoney, GameLogType.AdminRemoveMoney] as const;

/** Offers whose economic obligation is still open (317E). CLAIMED is terminal; deleted offers are gone. */
export const PENDING_OFFER_STATUSES = [OfferStatus.ONGOING, OfferStatus.ENDED] as const;

/**
 * 317E + 322B: offers whose market evidence must survive the ordinary 30-day purge.
 * - Open economic obligation: ONGOING or ENDED (including offers kept for review, 283B).
 * - Open custody obligation: a CLAIMED offer whose advertised Dinoz vanished (dinozId null,
 *   snapshot kept) and that still holds residual items or ingredients (281B). Its refund is
 *   settled, but the evidence explains where the residue came from until it is reviewed.
 * Decision 325B: the custody test is structural and deliberately conservative. Persistent data
 * cannot tell a real custody (D: refund with residual items, or E: ambiguous historical case)
 * from a normal settlement (C) whose transferred Dinoz was deleted afterwards: claims keep their
 * OfferItem rows, Offer.dinozId becomes null through onDelete SetNull, and no persistent column
 * records the delivery. Such a C offer therefore starts matching (false -> true) when its Dinoz
 * is deleted; whatever TEMPORARY logs it still has are then retained. That is over-retention of
 * an already settled offer, never the loss of needed evidence. Narrowing it needs a persistent
 * marker or cutoff that this helper does not invent (see the M1.B.2 report, 325B alternatives).
 */
export function offersHoldingMarketEvidenceWhere(offerIds: number[]): Prisma.OfferWhereInput {
	return {
		id: { in: offerIds },
		OR: [
			{ status: { in: [...PENDING_OFFER_STATUSES] } },
			{ status: OfferStatus.CLAIMED, dinozId: null, dinozDetails: { not: null }, items: { some: {} } }
		]
	};
}

export type FundingReviewReason =
	| 'missingWinningBid'
	| 'missingBidLog'
	| 'ambiguousBidLog'
	| 'bidSuperseded'
	| 'priorSettlement'
	| 'adminWalletAdjustment';

export type FundingEvidenceVerdict = { status: 'funded' } | { status: 'review'; reason: FundingReviewReason };

export interface WinningBidSnapshot {
	id: number;
	userId: string | null;
	value: number;
}

export interface EvidenceLog {
	type: GameLogType;
	userId: string | null;
	metadata: Prisma.JsonValue | null;
	values?: string[];
	createdAt: Date;
}

export interface LegacyFundingEvidenceInput {
	offerId: number;
	bid: WinningBidSnapshot | null;
	/** Every retained market log whose metadata.offerId is this offer. */
	offerLogs: EvidenceLog[];
	/** Retained administrative wallet logs targeting the winner. */
	adminWalletLogs: EvidenceLog[];
}

function asRecord(value: Prisma.JsonValue | null | undefined): Record<string, Prisma.JsonValue> | null {
	if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null;
	return value as Record<string, Prisma.JsonValue>;
}

function asInteger(value: Prisma.JsonValue | undefined): number | null {
	if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
	if (typeof value === 'string' && /^-?\d+$/.test(value)) {
		const parsed = Number(value);
		return Number.isSafeInteger(parsed) ? parsed : null;
	}
	return null;
}

/** Reads `metadata.offerId` as an integer, or null when absent or malformed. */
export function readOfferIdFromLogMetadata(metadata: Prisma.JsonValue | null | undefined): number | null {
	return asInteger(asRecord(metadata)?.offerId);
}

function isExactBidLog(log: EvidenceLog, offerId: number, bid: WinningBidSnapshot) {
	const metadata = asRecord(log.metadata);
	return (
		log.type === GameLogType.OfferBid &&
		metadata !== null &&
		log.userId === bid.userId &&
		asInteger(metadata.offerId) === offerId &&
		asInteger(metadata.bidId) === bid.id &&
		asInteger(metadata.value) === bid.value &&
		metadata.currency === MoneyType.TREASURE_TICKET
	);
}

/** A later bid whose recorded previous top bid is the winner means the winner was outbid and refunded. */
function supersedesWinner(log: EvidenceLog, bid: WinningBidSnapshot) {
	if (log.type !== GameLogType.OfferBid) return false;
	const metadata = asRecord(log.metadata);
	if (!metadata || asInteger(metadata.bidId) === bid.id) return false;
	const previous = asRecord(metadata.previousTopBid);
	return previous !== null && previous.userId === bid.userId && asInteger(previous.value) === bid.value;
}

/** An admin wallet log targets tickets when its payload or values say so; unknown currency counts as tickets. */
function touchesTreasureTickets(log: EvidenceLog) {
	const payload = asRecord(asRecord(log.metadata)?.payload);
	const declared = payload?.type ?? log.values?.[1];
	return declared === undefined || declared === null || declared === MoneyType.TREASURE_TICKET;
}

/** Pure evaluation of 316B. Must be called with logs read inside the protected transaction. */
export function evaluateLegacyFundingEvidence(input: LegacyFundingEvidenceInput): FundingEvidenceVerdict {
	const { offerId, bid } = input;
	if (!bid || !bid.userId) return { status: 'review', reason: 'missingWinningBid' };
	const matching = input.offerLogs.filter(log => isExactBidLog(log, offerId, bid));
	if (matching.length === 0) return { status: 'review', reason: 'missingBidLog' };
	if (matching.length > 1) return { status: 'review', reason: 'ambiguousBidLog' };
	if (input.offerLogs.some(log => supersedesWinner(log, bid))) return { status: 'review', reason: 'bidSuperseded' };
	if (input.offerLogs.some(log => SETTLEMENT_LOG_TYPES.has(log.type))) {
		return { status: 'review', reason: 'priorSettlement' };
	}
	const bidLoggedAt = matching[0].createdAt.getTime();
	const adjusted = input.adminWalletLogs.some(
		log =>
			log.userId === bid.userId &&
			log.createdAt.getTime() >= bidLoggedAt &&
			ADMIN_WALLET_LOG_TYPES.includes(log.type as (typeof ADMIN_WALLET_LOG_TYPES)[number]) &&
			touchesTreasureTickets(log)
	);
	if (adjusted) return { status: 'review', reason: 'adminWalletAdjustment' };
	return { status: 'funded' };
}

type EvidenceClient = Pick<Prisma.TransactionClient, 'gameLog'>;

const evidenceLogSelect = {
	type: true,
	userId: true,
	metadata: true,
	values: true,
	createdAt: true
} satisfies Prisma.GameLogSelect;

/**
 * Reads the evidence with the caller's transaction client and evaluates it.
 * The caller must already hold the account and offer locks (claimMarketOffer does),
 * so no market writer can add or settle bids for this offer concurrently.
 */
export async function evaluateLegacyFundingEvidenceTx(
	tx: EvidenceClient,
	offerId: number,
	bid: WinningBidSnapshot | null
): Promise<FundingEvidenceVerdict> {
	if (!bid || !bid.userId) return { status: 'review', reason: 'missingWinningBid' };
	const offerLogs = await tx.gameLog.findMany({
		where: {
			type: { in: [...MARKET_OFFER_LOG_TYPES] },
			metadata: { path: ['offerId'], equals: offerId }
		},
		select: evidenceLogSelect
	});
	const adminWalletLogs = await tx.gameLog.findMany({
		where: { type: { in: [...ADMIN_WALLET_LOG_TYPES] }, userId: bid.userId },
		select: evidenceLogSelect
	});
	return evaluateLegacyFundingEvidence({ offerId, bid, offerLogs, adminWalletLogs });
}

/**
 * Decision 317E (pure part): from a batch of expired TEMPORARY market logs, returns the ids
 * that may be purged. A log is protected while its offer still holds evidence (see
 * offersHoldingMarketEvidenceWhere). Logs without a readable offerId are not tied to an
 * obligation and follow the ordinary policy. Used by purgeExpiredMarketLogs.
 */
export function selectPurgeableMarketLogIds<Id>(
	logs: { id: Id; metadata: Prisma.JsonValue | null }[],
	pendingOfferIds: ReadonlySet<number>
): Id[] {
	return logs
		.filter(log => {
			const offerId = readOfferIdFromLogMetadata(log.metadata);
			return offerId === null || !pendingOfferIds.has(offerId);
		})
		.map(log => log.id);
}

/** Distinct offer ids referenced by a batch of logs, for the pending-offer lookup. */
export function collectReferencedOfferIds(logs: { metadata: Prisma.JsonValue | null }[]): number[] {
	const ids = new Set<number>();
	for (const log of logs) {
		const offerId = readOfferIdFromLogMetadata(log.metadata);
		if (offerId !== null) ids.add(offerId);
	}
	return [...ids].sort((a, b) => a - b);
}
