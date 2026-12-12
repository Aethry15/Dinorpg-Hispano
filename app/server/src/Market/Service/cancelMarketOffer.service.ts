import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState, GameLogType, OfferStatus } from '../../../../prisma/index.js';
import { createGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../prisma.js';
import { assertUserHasDinozAtMarket } from '../Helpers/market.helper.js';
import { addOfferContentToInventoryTx, assertUserCanReceiveOfferContent } from '../Helpers/marketInventory.helper.js';
import { lockMarketAccountsTx, lockMarketOfferTx } from '../Helpers/marketLocks.helper.js';
import { offerIdParamsSchema } from '../Schema/market.schema.js';
import {
	scheduleMarketExpirationAfterCommit,
	scheduleNextMarketOfferExpiration
} from './expireMarketOffers.service.js';

export async function cancelMarketOffer(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const params = offerIdParamsSchema.parse(req.params);
	const cancelledOffer = await prisma.$transaction(
		async tx => {
			await lockMarketAccountsTx(tx, [userId]);
			await lockMarketOfferTx(tx, params.offerId);
			await assertUserHasDinozAtMarket(userId, tx);
			const currentOffer = await tx.offer.findFirst({
				where: { id: params.offerId, status: OfferStatus.ONGOING },
				include: {
					items: true,
					bids: true,
					dinoz: { select: { id: true, userId: true, state: true } }
				}
			});
			if (!currentOffer || currentOffer.sellerId !== userId) throw new ExpectedError('invalidOffer');
			if (currentOffer.bids.length > 0) throw new ExpectedError('offerInProgress');
			const items = currentOffer.items
				.filter(item => !item.isIngredient)
				.map(item => ({ itemId: item.itemId, quantity: item.quantity }));
			const ingredients = currentOffer.items
				.filter(item => item.isIngredient)
				.map(item => ({ ingredientId: item.itemId, quantity: item.quantity }));
			await assertUserCanReceiveOfferContent(
				userId,
				{ items, ingredients, dinozId: currentOffer.dinozId, originalOwnerId: currentOffer.dinoz?.userId ?? null },
				tx
			);
			const deleted = await tx.offer.deleteMany({
				where: { id: currentOffer.id, sellerId: userId, status: OfferStatus.ONGOING, bids: { none: {} } }
			});
			if (deleted.count !== 1) throw new ExpectedError('invalidOffer');
			if (currentOffer.dinozId) {
				const restored = await tx.dinoz.updateMany({
					where: {
						id: currentOffer.dinozId,
						userId,
						state: DinozState.selling
					},
					data: { state: null }
				});
				if (restored.count !== 1) throw new ExpectedError('invalidDinozState');
			}
			await addOfferContentToInventoryTx(tx, userId, items, ingredients);
			await createGameLog(
				{
					type: GameLogType.OfferCancelled,
					userId,
					dinozId: currentOffer.dinozId,
					metadata: {
						offerId: currentOffer.id,
						total: currentOffer.total,
						dinozId: currentOffer.dinozId,
						items,
						ingredients
					}
				},
				tx
			);
			return currentOffer;
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
	req.log.info(
		{
			category: 'market',
			action: 'offer_cancelled',
			offerId: cancelledOffer.id,
			sellerId: userId,
			dinozId: cancelledOffer.dinozId,
			total: cancelledOffer.total,
			requestId: req.id
		},
		'Market offer cancelled'
	);
	await scheduleMarketExpirationAfterCommit(scheduleNextMarketOfferExpiration, req.log, 'offer_cancelled');
	return reply.send({ ok: true });
}
