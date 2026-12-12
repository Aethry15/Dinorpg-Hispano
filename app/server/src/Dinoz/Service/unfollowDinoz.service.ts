import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

type Params = {
	id: string;
};

export async function unfollowDinoz(req: FastifyRequest<{ Params: Params }>, _reply: FastifyReply) {
	const userId = req.user.id;
	const dinozId = Number(req.params.id);
	await withUserGameplayTransaction(userId, async tx => {
		const dinoz = await tx.dinoz.findUnique({
			where: { id: dinozId },
			select: { id: true, userId: true, leaderId: true }
		});
		if (!dinoz || dinoz.userId !== userId) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId } });
		}
		if (dinoz.leaderId === null) return;
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		const changed = await tx.dinoz.updateMany({
			where: { id: dinozId, userId, leaderId: dinoz.leaderId },
			data: { leaderId: null }
		});
		if (changed.count !== 1) throw new ExpectedError('invalidDinozState');
	});
}
