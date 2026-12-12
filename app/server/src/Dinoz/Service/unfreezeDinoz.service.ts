import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState } from '../../../../prisma/index.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { assertCanStartUnfreezingDinozAction, getUnfreezeAt } from '../../utils/dinoz/canFreezeDinozAction.js';
import { getActiveDinozCount, getUserMaxDinoz } from '../Controller/getActiveDinoz.js';

export async function unfreezeDinoz(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
	const userId = req.user.id;
	const dinozId = Number(req.params.id);
	if (!Number.isInteger(dinozId) || dinozId <= 0) {
		throw new ExpectedError('invalidId');
	}
	const unfreezeAt = getUnfreezeAt();
	await withUserGameplayTransaction(userId, async tx => {
		const [dinoz, user] = await Promise.all([
			tx.dinoz.findUnique({
				where: { id: dinozId },
				select: { id: true, userId: true, state: true, stateTimer: true }
			}),
			tx.user.findUnique({ where: { id: userId }, select: { id: true, leader: true, messie: true } })
		]);
		if (!dinoz) {
			throw new ExpectedError('dinozNotFound', { params: { dinozId } });
		}
		if (!user) {
			throw new ExpectedError('userNotFound', { params: { userId } });
		}
		if (dinoz.userId !== userId) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId } });
		}
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		const activeDinozCount = await getActiveDinozCount(userId, tx);
		const maxDinoz = getUserMaxDinoz({ leader: user.leader, messie: user.messie });
		assertCanStartUnfreezingDinozAction(dinoz.state, activeDinozCount, maxDinoz);
		const changed = await tx.dinoz.updateMany({
			where: { id: dinoz.id, userId, state: DinozState.frozen, stateTimer: dinoz.stateTimer },
			data: { state: DinozState.unfreezing, stateTimer: unfreezeAt }
		});
		if (changed.count !== 1) {
			throw new ExpectedError('invalidDinozState');
		}
	});
	return reply.send({
		success: true,
		unfreezeAt: unfreezeAt.toISOString()
	});
}
