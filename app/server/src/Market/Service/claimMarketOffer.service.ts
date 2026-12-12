import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState, GameLogType, MoneyType, OfferStatus, Prisma } from '../../../../prisma/index.js';
import { assertNoDemyomCurseTx } from '../../Dinoz/demyomCurseRestriction.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { createGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../prisma.js';
import { discoverUserSkillsTx } from '../../Skill/Controller/discoveredUserSkills.controller.js';
import { addTreasureTicketTx } from '../../User/Controller/money.controller.js';
import { assertUserHasDinozAtMarket } from '../Helpers/market.helper.js';
import { evaluateLegacyFundingEvidenceTx } from '../Helpers/marketFundingEvidence.helper.js';
import { addOfferContentToInventoryTx, assertUserCanReceiveOfferContent } from '../Helpers/marketInventory.helper.js';
import { lockMarketAccountsTx, lockMarketOfferTx } from '../Helpers/marketLocks.helper.js';
import { transferDinozRankingTx } from '../Helpers/marketRanking.helper.js';
import { offerIdParamsSchema } from '../Schema/market.schema.js';

const claimOfferInclude = {
	items: true,
	dinoz: {
		select: {
			id: true,
			userId: true,
			level: true,
			state: true,
			skills: { select: { skillId: true } },
			followers: { select: { id: true, userId: true } }
		}
	},
	bids: { orderBy: { value: 'desc' as const }, take: 1 }
} satisfies Prisma.OfferInclude;

type ClaimOffer = Prisma.OfferGetPayload<{ include: typeof claimOfferInclude }>;

function sameClaimParticipants(provisional: ClaimOffer, current: ClaimOffer) {
	return (
		provisional.id === current.id &&
		provisional.sellerId === current.sellerId &&
		provisional.dinozDetails === current.dinozDetails &&
		provisional.total === current.total &&
		provisional.endDate.getTime() === current.endDate.getTime() &&
		JSON.stringify(
			provisional.items.map(({ itemId, quantity, isIngredient }) => [itemId, quantity, isIngredient]).sort()
		) ===
			JSON.stringify(current.items.map(({ itemId, quantity, isIngredient }) => [itemId, quantity, isIngredient]).sort())
	);
}

export async function claimMarketOffer(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const params = offerIdParamsSchema.parse(req.params);
	const provisional = await prisma.offer.findFirst({
		where: { id: params.offerId, status: OfferStatus.ENDED },
		include: claimOfferInclude
	});
	if (!provisional) throw new ExpectedError('invalidOffer');
	const provisionalTop = provisional.bids[0] ?? null;
	const provisionalFollowerIds = provisional.dinoz?.followers.map(f => f.id).sort((a, b) => a - b) ?? [];
	const provisionalFollowerOwners = provisional.dinoz?.followers.map(f => f.userId) ?? [];
	let discoveredSkills: number[] = [];
	let rewardUnlocked: number | undefined;
	await prisma.$transaction(
		async tx => {
			await lockMarketAccountsTx(tx, [
				userId,
				provisional.sellerId,
				provisionalTop?.userId,
				...provisionalFollowerOwners
			]);
			await lockMarketOfferTx(tx, params.offerId);
			await assertUserHasDinozAtMarket(userId, tx);
			const offer = await tx.offer.findFirst({
				where: { id: params.offerId, status: OfferStatus.ENDED },
				include: claimOfferInclude
			});
			if (!offer || !sameClaimParticipants(provisional, offer)) throw new ExpectedError('invalidOffer');
			const winnerBid = offer.bids[0] ?? null;
			const currentFollowerIds = offer.dinoz?.followers.map(f => f.id).sort((a, b) => a - b) ?? [];
			const currentFollowerOwners = offer.dinoz?.followers.map(f => f.userId) ?? [];
			if (
				winnerBid?.id !== provisionalTop?.id ||
				winnerBid?.userId !== provisionalTop?.userId ||
				winnerBid?.value !== provisionalTop?.value ||
				offer.dinozId !== provisional.dinozId ||
				JSON.stringify(currentFollowerIds) !== JSON.stringify(provisionalFollowerIds) ||
				JSON.stringify([...currentFollowerOwners].sort()) !== JSON.stringify([...provisionalFollowerOwners].sort())
			) {
				throw new ExpectedError('invalidOffer');
			}
			const sellerId = offer.sellerId;
			const winnerId = winnerBid?.userId ?? null;
			const winnerExists = winnerId
				? Boolean(await tx.user.findUnique({ where: { id: winnerId }, select: { id: true } }))
				: false;
			if (sellerId !== null && winnerId === sellerId) throw new ExpectedError('invalidOffer');
			const validWinnerId = winnerExists && winnerId !== sellerId ? winnerId : null;
			if (validWinnerId && winnerBid && winnerBid.value < Math.ceil(offer.total / 1000)) {
				throw new ExpectedError('invalidOffer');
			}
			const isSeller = sellerId !== null && sellerId === userId;
			const isWinner = validWinnerId === userId;
			if (!isSeller && !isWinner) throw new ExpectedError('invalidOffer');
			const hasValidWinner = validWinnerId !== null;
			const targetUserId = hasValidWinner ? validWinnerId : sellerId;
			if (!targetUserId) throw new ExpectedError('invalidOffer');
			const missingAdvertisedDinoz = offer.dinoz === null && (offer.dinozId !== null || offer.dinozDetails !== null);
			const sellerlessDinozIsAmbiguous =
				sellerId === null && !missingAdvertisedDinoz && (offer.dinozId !== null || offer.dinozDetails !== null);
			if (sellerlessDinozIsAmbiguous) throw new ExpectedError('invalidOffer');
			if (hasValidWinner && sellerId && offer.dinoz) {
				await assertNoActiveMtDungeon(sellerId, [offer.dinoz.id], tx, 'invalidDinozState', 400);
				await assertNoDemyomCurseTx(tx, sellerId, isWinner ? 'buy' : 'sell', offer.dinoz.id);
			}
			const items = offer.items
				.filter(item => !item.isIngredient)
				.map(item => ({ itemId: item.itemId, quantity: item.quantity }));
			const ingredients = offer.items
				.filter(item => item.isIngredient)
				.map(item => ({ ingredientId: item.itemId, quantity: item.quantity }));
			if (!missingAdvertisedDinoz) {
				await assertUserCanReceiveOfferContent(
					targetUserId,
					{
						items,
						ingredients,
						dinozId: offer.dinozId,
						originalOwnerId: offer.dinoz?.userId ?? null
					},
					tx
				);
			}
			// 280B/281B legacy recoveries require the combined evidence of 316B, re-read
			// under the locks above. Without it the offer stays ENDED for review (283B).
			const isLegacyRecovery = missingAdvertisedDinoz || (sellerId === null && hasValidWinner);
			if (isLegacyRecovery) {
				const evidence = await evaluateLegacyFundingEvidenceTx(tx, offer.id, winnerBid);
				if (evidence.status !== 'funded') {
					req.log.warn(
						{
							category: 'market',
							action: 'legacy_claim_pending_review',
							offerId: offer.id,
							claimedBy: userId,
							reason: evidence.reason,
							requestId: req.id
						},
						'Legacy market offer kept for review'
					);
					throw new ExpectedError('invalidOffer');
				}
			}
			const claimed = await tx.offer.updateMany({
				where: { id: offer.id, sellerId, status: OfferStatus.ENDED },
				data: { status: OfferStatus.CLAIMED }
			});
			if (claimed.count !== 1) throw new ExpectedError('invalidOffer');
			if (missingAdvertisedDinoz) {
				// Funding was proven above (316B). Settle it exactly once through the
				// ENDED->CLAIMED CAS; leave all residual offer contents attached to the
				// claimed offer for review instead of delivering a partial substitute.
				if (
					!hasValidWinner ||
					!winnerBid ||
					!winnerId ||
					!isWinner ||
					winnerBid.value < Math.ceil(offer.total / 1000)
				) {
					throw new ExpectedError('invalidOffer');
				}
				await addTreasureTicketTx(tx, winnerId, winnerBid.value);
				await createGameLog(
					{
						type: GameLogType.OfferWon,
						userId: winnerId,
						actorUserId: userId,
						dinozId: null,
						metadata: {
							offerId: offer.id,
							sellerId,
							claimedBy: userId,
							bidId: winnerBid.id,
							bidValue: winnerBid.value,
							settlement: 'missingDinozRefund',
							refundedValue: winnerBid.value,
							currency: MoneyType.TREASURE_TICKET,
							residualItems: offer.items.length
						}
					},
					tx
				);
			} else if (hasValidWinner && winnerBid) {
				if (!sellerId) {
					// A sellerless legacy offer has no payee. Its valid winner may
					// receive recoverable escrowed contents, but no gold is created.
					if (!isWinner) throw new ExpectedError('invalidOffer');
					await createGameLog(
						{
							type: GameLogType.OfferWon,
							userId: validWinnerId,
							actorUserId: userId,
							dinozId: null,
							metadata: {
								offerId: offer.id,
								sellerId: null,
								claimedBy: userId,
								bidValue: winnerBid.value,
								legacySellerlessRecovery: true
							}
						},
						tx
					);
				} else {
					const sellerGold = winnerBid.value * 1000;
					await tx.userWallet.update({
						where: { userId_type: { userId: sellerId, type: MoneyType.GOLD } },
						data: { amount: { increment: sellerGold } }
					});
					await createGameLog(
						{
							type: GameLogType.GoldWon,
							userId: sellerId,
							actorUserId: userId,
							dinozId: offer.dinoz?.id ?? null,
							values: [String(sellerGold)],
							metadata: {
								source: 'market',
								offerId: offer.id,
								winnerId: validWinnerId,
								claimedBy: userId,
								bidValue: winnerBid.value,
								amount: sellerGold,
								wallet: MoneyType.GOLD
							}
						},
						tx
					);
					await createGameLog(
						{
							type: GameLogType.OfferWon,
							userId: validWinnerId,
							actorUserId: userId,
							dinozId: offer.dinoz?.id ?? null,
							metadata: {
								offerId: offer.id,
								sellerId,
								claimedBy: userId,
								bidValue: winnerBid.value
							}
						},
						tx
					);
				}
			}
			if (!missingAdvertisedDinoz && offer.dinozId && offer.dinoz && sellerId) {
				if (hasValidWinner) {
					const transferred = await tx.dinoz.updateMany({
						where: { id: offer.dinozId, userId: sellerId, state: DinozState.selling },
						data: { userId: targetUserId, state: null, leaderId: null }
					});
					if (transferred.count !== 1) throw new ExpectedError('invalidDinozState');
					if (provisionalFollowerIds.length > 0) {
						const detached = await tx.dinoz.updateMany({
							where: { id: { in: provisionalFollowerIds }, leaderId: offer.dinozId },
							data: { leaderId: null }
						});
						if (detached.count !== provisionalFollowerIds.length) throw new ExpectedError('invalidDinozState');
					}
					const discovery = await discoverUserSkillsTx(tx, {
						userId: targetUserId,
						skillIds: offer.dinoz.skills.map(skill => skill.skillId)
					});
					discoveredSkills = discovery.discoveredSkills;
					rewardUnlocked = discovery.rewardUnlocked;
					await transferDinozRankingTx(tx, { sellerId, winnerId: targetUserId, dinozLevel: offer.dinoz.level });
				} else {
					const restored = await tx.dinoz.updateMany({
						where: { id: offer.dinozId, userId: sellerId, state: DinozState.selling },
						data: { state: null }
					});
					if (restored.count !== 1) throw new ExpectedError('invalidDinozState');
				}
			}
			if (!missingAdvertisedDinoz) await addOfferContentToInventoryTx(tx, targetUserId, items, ingredients);
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
	req.log.info(
		{
			category: 'market',
			action: 'offer_claimed',
			offerId: params.offerId,
			claimedBy: userId,
			winningBidValue: provisionalTop?.value ?? null,
			dinozId: provisional.dinozId,
			requestId: req.id
		},
		'Market offer claimed'
	);
	return reply.send({ ok: true, discoveredSkills, rewardUnlocked });
}
