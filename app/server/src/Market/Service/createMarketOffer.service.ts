import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { MARKET_OFFER_DURATION_MS } from '@dinorpg/core/models/market/constants.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState, GameLogType, OfferStatus } from '../../../../prisma/index.js';
import { assertDinozNotConcentratingTx } from '../../Dinoz/Controller/concentrationDinoz.controller.js';
import { assertNoDemyomCurseTx } from '../../Dinoz/demyomCurseRestriction.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { createGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../prisma.js';
import { assertDinozNotInActiveTournamentTx, assertUserHasDinozAtMarket } from '../Helpers/market.helper.js';
import { assertUserOwnsOfferContent, removeOfferContentFromInventoryTx } from '../Helpers/marketInventory.helper.js';
import { lockMarketAccountsTx, lockMarketSellerTx } from '../Helpers/marketLocks.helper.js';
import { createMarketOfferBodySchema } from '../Schema/market.schema.js';
import {
	scheduleMarketExpirationAfterCommit,
	scheduleNextMarketOfferExpiration
} from './expireMarketOffers.service.js';

export async function createMarketOffer(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const body = createMarketOfferBodySchema.parse(req.body);
	const dinozId = body.dinozId ?? null;
	if (!dinozId && body.items.length === 0 && body.ingredients.length === 0) {
		throw new ExpectedError('emptyOffer');
	}
	const offer = await prisma.$transaction(
		async tx => {
			await lockMarketAccountsTx(tx, [userId]);
			await lockMarketSellerTx(tx, userId);
			await assertUserHasDinozAtMarket(userId, tx);
			const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, name: true } });
			await assertUserOwnsOfferContent(userId, body.items, body.ingredients, tx);
			if (dinozId) {
				const dinoz = await tx.dinoz.findFirst({
					where: { id: dinozId, userId },
					select: {
						id: true,
						placeId: true,
						state: true,
						leaderId: true,
						followers: { select: { id: true } },
						items: { select: { id: true } },
						concentration: { select: { dinozId: true } },
						devourerDefendedId: true,
						DojoTeam: { where: { fighted: false }, select: { id: true }, take: 1 }
					}
				});
				if (!dinoz) throw new ExpectedError('invalidDinoz');
				if (dinoz.placeId !== PlaceEnum.PLACE_DU_MARCHE) throw new ExpectedError('dinozNotAtMarket');
				if (dinoz.state === DinozState.selling) throw new ExpectedError('dinozAlreadySelling');
				if (dinoz.state !== null) throw new ExpectedError('invalidDinozState');
				if (dinoz.leaderId || dinoz.followers.length > 0) throw new ExpectedError('dinozInGroup');
				if (dinoz.items.length > 0) throw new ExpectedError('equippedItems');
				if (dinoz.devourerDefendedId !== null) throw new ExpectedError('invalidDinozState');
				if (dinoz.DojoTeam.length > 0) throw new ExpectedError('invalidDinozState');
				await assertNoActiveMtDungeon(userId, [dinozId], tx, 'invalidDinozState', 400);
				await assertNoDemyomCurseTx(tx, userId, 'sell', dinozId);
				await assertDinozNotInActiveTournamentTx(tx, dinozId);
				await assertDinozNotConcentratingTx(tx, dinozId);
				if (dinoz.concentration) throw new ExpectedError('dinozConcentrating', { params: { dinozId } });
				const changed = await tx.dinoz.updateMany({
					where: {
						id: dinozId,
						userId,
						placeId: PlaceEnum.PLACE_DU_MARCHE,
						state: null,
						leaderId: null,
						followers: { none: {} },
						items: { none: {} },
						concentration: { is: null }
					},
					data: { state: DinozState.selling }
				});
				if (changed.count !== 1) throw new ExpectedError('invalidDinozState');
			}
			const existingOffer = await tx.offer.findFirst({
				where: { sellerId: userId, status: OfferStatus.ONGOING },
				select: { id: true }
			});
			if (existingOffer) throw new ExpectedError('alreadyOffer');
			await removeOfferContentFromInventoryTx(tx, userId, body.items, body.ingredients);
			const createdOffer = await tx.offer.create({
				data: {
					sellerId: userId,
					sellerName: user.name,
					dinozId,
					total: body.total,
					endDate: new Date(Date.now() + MARKET_OFFER_DURATION_MS),
					status: OfferStatus.ONGOING,
					items: {
						create: [
							...body.items.map(item => ({ itemId: item.itemId, quantity: item.quantity, isIngredient: false })),
							...body.ingredients.map(ingredient => ({
								itemId: ingredient.ingredientId,
								quantity: ingredient.quantity,
								isIngredient: true
							}))
						]
					}
				}
			});
			await createGameLog(
				{
					type: GameLogType.OfferNew,
					userId,
					dinozId,
					values: [],
					metadata: {
						offerId: createdOffer.id,
						total: body.total,
						dinozId,
						items: body.items,
						ingredients: body.ingredients,
						endDate: createdOffer.endDate.toISOString()
					}
				},
				tx
			);
			return createdOffer;
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
	req.log.info(
		{
			category: 'market',
			action: 'offer_created',
			offerId: offer.id,
			sellerId: userId,
			dinozId,
			total: body.total,
			itemCount: body.items.length,
			ingredientCount: body.ingredients.length,
			requestId: req.id
		},
		'Market offer created'
	);
	await scheduleMarketExpirationAfterCommit(scheduleNextMarketOfferExpiration, req.log, 'offer_created');
	return reply.send(offer);
}
