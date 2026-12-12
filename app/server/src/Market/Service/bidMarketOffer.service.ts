import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { GameLogType, MoneyType, OfferStatus } from '../../../../prisma/index.js';
import { assertNoDemyomCurseTx } from '../../Dinoz/demyomCurseRestriction.js';
import { createGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../prisma.js';
import { assertUserHasDinozAtMarket } from '../Helpers/market.helper.js';
import { lockMarketAccountsTx, lockMarketOfferTx } from '../Helpers/marketLocks.helper.js';
import { bidOfferBodySchema, offerIdParamsSchema } from '../Schema/market.schema.js';
import {
	scheduleMarketExpirationAfterCommit,
	scheduleNextMarketOfferExpiration
} from './expireMarketOffers.service.js';

export async function bidMarketOffer(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const params = offerIdParamsSchema.parse(req.params);
	const body = bidOfferBodySchema.parse(req.body);
	const provisional = await prisma.offer.findFirst({
		where: { id: params.offerId, status: OfferStatus.ONGOING },
		include: { bids: { orderBy: { value: 'desc' }, take: 1 } }
	});
	if (!provisional) throw new ExpectedError('invalidOffer');
	const provisionalTop = provisional.bids[0] ?? null;
	const bidDetails = await prisma.$transaction(
		async tx => {
			await lockMarketAccountsTx(tx, [
				userId,
				provisionalTop?.userId,
				provisional.dinozId ? provisional.sellerId : null
			]);
			await lockMarketOfferTx(tx, params.offerId);
			await assertUserHasDinozAtMarket(userId, tx);
			const offer = await tx.offer.findFirst({
				where: { id: params.offerId, status: OfferStatus.ONGOING },
				include: { bids: { orderBy: { value: 'desc' }, take: 1 } }
			});
			if (!offer || offer.sellerId === userId) throw new ExpectedError('invalidOffer');
			const topBid = offer.bids[0] ?? null;
			if (
				offer.sellerId !== provisional.sellerId ||
				offer.dinozId !== provisional.dinozId ||
				offer.total !== provisional.total ||
				offer.endDate.getTime() !== provisional.endDate.getTime() ||
				topBid?.id !== provisionalTop?.id ||
				topBid?.userId !== provisionalTop?.userId ||
				topBid?.value !== provisionalTop?.value
			) {
				throw new ExpectedError('invalidOffer');
			}
			if (offer.endDate <= new Date()) throw new ExpectedError('offerEnded');
			if (offer.dinozId && offer.sellerId) {
				await assertNoDemyomCurseTx(tx, offer.sellerId, 'buy', offer.dinozId);
			}
			const minimumBid = Math.ceil(offer.total / 1000);
			if (body.value < minimumBid || (topBid && body.value <= topBid.value)) {
				throw new ExpectedError('bidIsLower');
			}
			if (topBid?.userId) {
				await tx.userWallet.update({
					where: { userId_type: { userId: topBid.userId, type: MoneyType.TREASURE_TICKET } },
					data: { amount: { increment: topBid.value } }
				});
			}
			const debited = await tx.userWallet.updateMany({
				where: { userId, type: MoneyType.TREASURE_TICKET, amount: { gte: body.value } },
				data: { amount: { decrement: body.value } }
			});
			if (debited.count !== 1) throw new ExpectedError('notEnoughTickets');
			const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
			const bid = await tx.offerBid.create({
				data: { offerId: offer.id, userId, userName: user.name, value: body.value }
			});
			await createGameLog(
				{
					type: GameLogType.OfferBid,
					userId,
					values: [],
					metadata: {
						offerId: offer.id,
						bidId: bid.id,
						value: body.value,
						currency: MoneyType.TREASURE_TICKET,
						sellerId: offer.sellerId,
						previousTopBid: topBid ? { userId: topBid.userId, value: topBid.value } : null
					}
				},
				tx
			);
			return { bidId: bid.id, sellerId: offer.sellerId, previousBidValue: topBid?.value ?? null };
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
	req.log.info(
		{
			category: 'market',
			action: 'bid_placed',
			offerId: params.offerId,
			bidId: bidDetails.bidId,
			bidderId: userId,
			sellerId: bidDetails.sellerId,
			value: body.value,
			previousBidValue: bidDetails.previousBidValue,
			currency: MoneyType.TREASURE_TICKET,
			requestId: req.id
		},
		'Market bid placed'
	);
	await scheduleMarketExpirationAfterCommit(scheduleNextMarketOfferExpiration, req.log, 'offer_bid_placed');
	return reply.send({ ok: true });
}
