import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { withDinozGroupGameplayLocks } from './groupGameplayLock.helper.js';

type Params = {
	id: string;
};

export async function disband(req: FastifyRequest<{ Params: Params }>, _reply: FastifyReply) {
	const userId = req.user.id;
	const dinozId = Number(req.params.id);
	await withDinozGroupGameplayLocks(userId, dinozId, async tx => {
		const dinoz = await tx.dinoz.findUnique({
			where: { id: dinozId },
			select: { id: true, userId: true, followers: { select: { id: true, userId: true } } }
		});
		if (!dinoz || dinoz.userId !== userId) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId } });
		}
		if (dinoz.followers.length === 0) return;
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		const detached = await tx.dinoz.updateMany({
			where: { id: { in: dinoz.followers.map(follower => follower.id) }, leaderId: dinozId },
			data: { leaderId: null }
		});
		if (detached.count !== dinoz.followers.length) throw new ExpectedError('invalidDinozState');
	});
}
