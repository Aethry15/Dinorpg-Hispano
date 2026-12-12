import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { z } from 'zod';

import { DinozState, GameLogType, MoneyType, OfferStatus, Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { addStatusToDinoz } from '../../Dinoz/Controller/dinozStatus.controller.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { assertOperator } from '../../Dungeon/Service/mtDungeonFightRecovery.service.js';
import { provesDemyomVictory } from '../../Dungeon/Service/mtDungeonProgress.service.js';
import { createGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { evaluateLegacyFundingEvidenceTx } from '../../Market/Helpers/marketFundingEvidence.helper.js';
import {
	addOfferContentToInventoryTx,
	assertUserCanReceiveOfferContent
} from '../../Market/Helpers/marketInventory.helper.js';
import { lockMarketAccountsTx, lockMarketOfferTx } from '../../Market/Helpers/marketLocks.helper.js';
import { prisma } from '../../prisma.js';
import {
	canonicalizeMonislJson,
	MonislScenarioStateError,
	readMonislScenarioState
} from '../../Scenario/Service/monislScenarioState.service.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const restoreOperation = 'n35-restore-curse';
const cancelOperation = 'n35-cancel-funded-offer';
const positive = z.number().int().positive();
const custodySchema = z.object({
	dinozId: positive,
	total: positive,
	items: z.array(z.object({ itemId: positive, quantity: positive })),
	ingredients: z.array(z.object({ ingredientId: positive, quantity: positive }))
});
const byItemId = (a: { itemId: number }, b: { itemId: number }) => a.itemId - b.itemId;
const byIngredientId = (a: { ingredientId: number }, b: { ingredientId: number }) => a.ingredientId - b.ingredientId;

function unsafe(): never {
	throw new ExpectedError('demyomRecoveryReviewRequired', { statusCode: 409 });
}

async function replay(
	tx: Prisma.TransactionClient,
	type: GameLogType,
	operation: string,
	key: string,
	value: string | number,
	operatorId: string,
	request: Prisma.JsonObject
) {
	const logs = await tx.gameLog.findMany({
		where: {
			type,
			retention: 'AUDIT',
			AND: [{ metadata: { path: ['operation'], equals: operation } }, { metadata: { path: [key], equals: value } }]
		},
		select: { actorUserId: true, metadata: true },
		take: 2
	});
	if (!logs.length) return false;
	const log = logs[0]!;
	const meta = log.metadata as Prisma.JsonObject;
	if (logs.length !== 1 || log.actorUserId !== operatorId || meta.request !== canonicalizeMonislJson(request)) unsafe();
	return true;
}

export async function restoreDemyomCurse(
	operatorId: string,
	input: { userId: string; dinozId: number; victoryAttemptId: string; reason: string }
) {
	const { userId, dinozId, victoryAttemptId, reason } = input;
	return withUserGameplayTransaction(userId, async tx => {
		await assertOperator(tx, operatorId);
		if (
			await replay(
				tx,
				GameLogType.AdminAddStatus,
				restoreOperation,
				'victoryAttemptId',
				victoryAttemptId,
				operatorId,
				input
			)
		)
			return { outcome: 'already-applied' as const };
		if (!gameConfig.world.activeFeatures.includes('monisl')) unsafe();
		const victory = await tx.mtDungeonFightReceipt.findFirst({
			where: { attemptId: victoryAttemptId, userId, scenarioIndex: 0 },
			select: { result: true, leaderDinozId: true }
		});
		if (!victory || !provesDemyomVictory(victory)) unsafe();
		const scenario = await readMonislScenarioState(tx, userId).catch(error => {
			if (error instanceof MonislScenarioStateError) unsafe();
			throw error;
		});
		// The mandatory Frutox audience uses cuzmal in stages 5 and 6 (monisl.xml).
		if (scenario.progression !== 5 && scenario.progression !== 6) unsafe();
		const candidate = await tx.dinoz.findFirst({
			where: {
				id: dinozId,
				userId,
				life: { gt: 0 },
				state: null,
				canRename: false,
				concentration: null,
				status: { some: { statusId: DinozStatusId.MONISL } }
			},
			select: { id: true }
		});
		if (!candidate) unsafe();
		// Account ownership includes dead Dinoz and those still in recoverable market custody.
		if (await tx.dinozStatus.count({ where: { statusId: curse, dinoz: { userId } } })) unsafe();
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		await addStatusToDinoz(dinozId, curse, tx);
		await createGameLog(
			{
				type: GameLogType.AdminAddStatus,
				retention: 'AUDIT',
				actorUserId: operatorId,
				userId,
				dinozId,
				values: [String(dinozId), String(curse)],
				metadata: {
					operation: restoreOperation,
					victoryAttemptId,
					progression: scenario.progression,
					reason,
					statusId: curse,
					request: canonicalizeMonislJson(input)
				}
			},
			tx
		);
		return { outcome: 'applied' as const };
	});
}

const offerParties = {
	sellerId: true,
	dinozId: true,
	bids: { orderBy: [{ value: 'desc' }, { id: 'asc' }], take: 2 }
} satisfies Prisma.OfferSelect;

export async function cancelFundedCursedOffer(
	operatorId: string,
	input: { offerId: number; bidId: number; reason: string }
) {
	const { offerId, bidId, reason } = input;
	await assertOperator(prisma, operatorId);
	const provisional = await prisma.offer.findUnique({ where: { id: offerId }, select: offerParties });
	return prisma.$transaction(
		async tx => {
			await lockMarketAccountsTx(tx, [operatorId, provisional?.sellerId, provisional?.bids[0]?.userId]);
			await lockMarketOfferTx(tx, offerId);
			await assertOperator(tx, operatorId);
			if (await replay(tx, GameLogType.OfferCancelled, cancelOperation, 'offerId', offerId, operatorId, input))
				return { outcome: 'already-applied' as const };
			const offer = await tx.offer.findUnique({
				where: { id: offerId },
				include: { items: true, bids: offerParties.bids, dinoz: { select: { userId: true, state: true } } }
			});
			const bid = offer?.bids[0];
			if (
				!offer ||
				!provisional ||
				!bid?.userId ||
				bid.id !== bidId ||
				bid.id !== provisional.bids[0]?.id ||
				bid.userId !== provisional.bids[0]?.userId ||
				bid.value !== provisional.bids[0]?.value ||
				offer.dinozId !== provisional.dinozId ||
				!offer.dinozId ||
				!offer.sellerId ||
				offer.sellerId !== provisional.sellerId ||
				offer.sellerId === bid.userId ||
				offer.dinoz?.userId !== offer.sellerId ||
				offer.dinoz.state !== DinozState.selling ||
				(offer.status !== OfferStatus.ONGOING && offer.status !== OfferStatus.ENDED) ||
				bid.value < Math.max(1, Math.ceil(offer.total / 1000)) ||
				offer.bids[1]?.value === bid.value
			)
				unsafe();
			const { sellerId, dinozId } = offer;
			if (!(await tx.dinozStatus.findUnique({ where: { statusId_dinozId: { statusId: curse, dinozId } } }))) unsafe();
			await assertNoActiveMtDungeon(sellerId, [dinozId], tx);
			if ((await evaluateLegacyFundingEvidenceTx(tx, offerId, bid)).status !== 'funded') unsafe();
			const debitLogs = await tx.gameLog.findMany({
				where: {
					type: GameLogType.OfferBid,
					AND: [{ metadata: { path: ['offerId'], equals: offerId } }, { metadata: { path: ['bidId'], equals: bidId } }]
				},
				select: { id: true, createdAt: true, userId: true },
				take: 2
			});
			const debitLog = debitLogs[0];
			if (debitLogs.length !== 1 || !debitLog || debitLog.userId !== bid.userId) unsafe();
			const publications = await tx.gameLog.findMany({
				where: { type: GameLogType.OfferNew, userId: sellerId, metadata: { path: ['offerId'], equals: offerId } },
				select: { metadata: true, id: true },
				take: 2
			});
			const published = custodySchema.safeParse(publications[0]?.metadata);
			if (
				publications.length !== 1 ||
				!published.success ||
				published.data.dinozId !== dinozId ||
				published.data.total !== offer.total
			)
				unsafe();
			const items = offer.items
				.filter(item => !item.isIngredient)
				.map(({ itemId, quantity }) => ({ itemId, quantity }))
				.sort(byItemId);
			const ingredients = offer.items
				.filter(item => item.isIngredient)
				.map(({ itemId, quantity }) => ({ ingredientId: itemId, quantity }))
				.sort(byIngredientId);
			if (
				canonicalizeMonislJson(items) !== canonicalizeMonislJson(published.data.items.sort(byItemId)) ||
				canonicalizeMonislJson(ingredients) !== canonicalizeMonislJson(published.data.ingredients.sort(byIngredientId))
			)
				unsafe();
			await assertUserCanReceiveOfferContent(sellerId, { items, ingredients, dinozId, originalOwnerId: sellerId }, tx);
			const refunded = await tx.userWallet.updateMany({
				where: {
					userId: bid.userId,
					type: MoneyType.TREASURE_TICKET,
					amount: { gte: 0, lte: 2_147_483_647 - bid.value }
				},
				data: { amount: { increment: bid.value } }
			});
			const released = await tx.dinoz.updateMany({
				where: { id: dinozId, userId: sellerId, state: DinozState.selling },
				data: { state: null }
			});
			if (refunded.count !== 1 || released.count !== 1) unsafe();
			await addOfferContentToInventoryTx(tx, sellerId, items, ingredients);
			const removed = await tx.offer.deleteMany({ where: { id: offerId, sellerId, dinozId, status: offer.status } });
			if (removed.count !== 1) unsafe();
			await createGameLog(
				{
					type: GameLogType.OfferCancelled,
					retention: 'AUDIT',
					actorUserId: operatorId,
					userId: sellerId,
					dinozId,
					metadata: {
						operation: cancelOperation,
						offerId,
						statusBefore: offer.status,
						dinozId,
						bidId,
						bidderId: bid.userId,
						refunded: bid.value,
						currency: MoneyType.TREASURE_TICKET,
						items,
						ingredients,
						publicationLogId: String(publications[0]!.id),
						debitLogId: String(debitLog.id),
						debitRecordedAt: debitLog.createdAt.toISOString(),
						reason,
						request: canonicalizeMonislJson(input)
					}
				},
				tx
			);
			return { outcome: 'applied' as const };
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
}
