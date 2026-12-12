import { ItemEffect } from '@dinorpg/core/models/enums/ItemEffect.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState, GameLogType } from '../../../../prisma/index.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { safeCreateGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { advanceStarScenarioOnNaturalResurrectTx } from '../../Scenario/Controller/starScenario.controller.js';
import { incrementUserStat } from '../../Stats/stats.service.js';
import { withDinozGroupGameplayLocks } from './groupGameplayLock.helper.js';

type Params = {
	id: string;
};

export async function resurrectDinoz(req: FastifyRequest<{ Params: Params }>, _reply: FastifyReply) {
	const user = req.user;
	if (!user) {
		throw new ExpectedError('userNotFound');
	}
	const dinozId = +req.params.id;
	const resurrectPlaceId = PlaceEnum.DINOVILLE;
	const dinozData = await withDinozGroupGameplayLocks(user.id, dinozId, async tx => {
		const dinoz = await tx.dinoz.findUnique({
			where: { id: dinozId },
			select: {
				id: true,
				userId: true,
				name: true,
				life: true,
				experience: true,
				placeId: true,
				state: true,
				followers: { select: { id: true, userId: true } }
			}
		});
		if (!dinoz) {
			throw new ExpectedError('dinozNotFound', { params: { dinozId } });
		}
		if (dinoz.userId !== user.id) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId: user.id } });
		}
		if (dinoz.state === DinozState.selling) throw new ExpectedError('dinozAlreadySelling');
		if (dinoz.life > 0) throw new ExpectedError(`${dinoz.name} is not dead`);
		await assertNoActiveMtDungeon(user.id, [dinozId], tx, 'dungeonHealingBlocked', 403);
		const resurrected = await tx.dinoz.updateMany({
			where: { id: dinozId, userId: user.id, state: dinoz.state, life: { lte: 0 }, placeId: dinoz.placeId },
			data: {
				life: 1,
				experience: Math.round(dinoz.experience / 2),
				placeId: resurrectPlaceId,
				leaderId: null
			}
		});
		if (resurrected.count !== 1) throw new ExpectedError('invalidDinozState');
		if (dinoz.followers.length > 0) {
			const detached = await tx.dinoz.updateMany({
				where: {
					id: { in: dinoz.followers.map(follower => follower.id) },
					leaderId: dinozId
				},
				data: { leaderId: null }
			});
			if (detached.count !== dinoz.followers.length) throw new ExpectedError('invalidDinozState');
		}
		const progressed = await advanceStarScenarioOnNaturalResurrectTx(tx, {
			userId: user.id,
			deathPlaceId: dinoz.placeId,
			resurrectPlaceId
		});
		await incrementUserStat(StatTracking.DEATHS, user.id, 1, tx);
		return { name: dinoz.name, progressed };
	});
	safeCreateGameLog({
		type: GameLogType.Revive,
		userId: user.id,
		dinozId,
		dinozNameSnapshot: dinozData.name,
		metadata: {
			info: 'no item used'
		}
	});
	return dinozData.progressed
		? {
				category: ItemEffect.QUEST,
				value: 'scenarios.star.texts.resurrectStarFound'
			}
		: undefined;
}
