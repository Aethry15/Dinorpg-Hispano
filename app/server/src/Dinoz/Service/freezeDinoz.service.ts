import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState } from '../../../../prisma/index.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { assertCanFreezeDinozAction } from '../../utils/dinoz/canFreezeDinozAction.js';
import { assertDinozNotConcentratingTx } from '../Controller/concentrationDinoz.controller.js';
import { withDinozGroupGameplayLocks } from './groupGameplayLock.helper.js';

export async function freezeDinoz(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
	const userId = req.user.id;
	const dinozId = Number(req.params.id);
	if (!Number.isInteger(dinozId) || dinozId <= 0) {
		throw new ExpectedError('invalidId');
	}
	await withDinozGroupGameplayLocks(userId, dinozId, async tx => {
		const dinoz = await tx.dinoz.findUnique({
			where: { id: dinozId },
			select: {
				id: true,
				userId: true,
				placeId: true,
				life: true,
				state: true,
				stateTimer: true,
				leaderId: true,
				status: { select: { statusId: true } },
				followers: { select: { id: true } }
			}
		});
		if (!dinoz) {
			throw new ExpectedError('dinozNotFound', { params: { dinozId } });
		}
		if (dinoz.userId !== userId) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId } });
		}
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		await assertDinozNotConcentratingTx(tx, dinozId);
		assertCanFreezeDinozAction(dinoz);
		const changed = await tx.dinoz.updateMany({
			where: { id: dinozId, userId, state: dinoz.state, placeId: dinoz.placeId, life: dinoz.life },
			data: { state: DinozState.frozen, stateTimer: null }
		});
		if (changed.count !== 1) {
			throw new ExpectedError('invalidDinozState');
		}
		if (dinoz.leaderId) {
			const detached = await tx.dinoz.updateMany({
				where: { id: dinoz.id, userId, leaderId: dinoz.leaderId },
				data: { leaderId: null }
			});
			if (detached.count !== 1) throw new ExpectedError('invalidDinozState');
		}
		if (dinoz.followers.length > 0) {
			const detached = await tx.dinoz.updateMany({
				where: {
					id: { in: dinoz.followers.map(follower => follower.id) },
					leaderId: dinoz.id
				},
				data: {
					leaderId: null
				}
			});
			if (detached.count !== dinoz.followers.length) throw new ExpectedError('invalidDinozState');
		}
	});
	return reply.send({
		success: true
	});
}
