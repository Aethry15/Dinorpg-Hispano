import { Item } from '@dinorpg/core/models/items/itemList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { getMaxFollowers, haveElementAffinity } from '@dinorpg/core/utils/dinozUtils.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { assertDinozAvailableForGroup } from '../../utils/dinoz/assertDinozAvailableForGroup.js';
import { getLeaderWithFollowers } from '../Controller/getLeaderWithFollowers.controller.js';

type Params = {
	id: string;
	targetId: string;
};

export async function changeLeaderDinozGroup(req: FastifyRequest<{ Params: Params }>, _reply: FastifyReply) {
	const userId = req.user.id;
	const dinozId = Number(req.params.id);
	const currentLeaderId = Number(req.params.targetId);
	await withUserGameplayTransaction(userId, async tx => {
		const dinoz = await tx.dinoz.findUnique({ where: { id: dinozId }, select: { id: true, userId: true } });
		if (!dinoz || dinoz.userId !== userId) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId, userId } });
		}
		const currentLeader = await getLeaderWithFollowers(dinozId, tx);
		if (!currentLeader) throw new ExpectedError('No leader found for this dinoz');
		if (currentLeader.userId !== userId) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId: currentLeader.id, userId } });
		}
		if (currentLeader.id !== currentLeaderId) {
			throw new ExpectedError('dinozGroupLeaderMismatch', {
				params: { dinozId, expectedLeaderId: currentLeader.id, receivedLeaderId: currentLeaderId }
			});
		}
		const newLeader = currentLeader.followers.find(f => f.id === dinozId);
		if (!newLeader) throw new ExpectedError('Dinoz not found as a follower of the current leader');
		if (newLeader.userId !== userId || currentLeader.followers.some(f => f.userId !== userId)) {
			throw new ExpectedError('dinozDoesNotBelongToUser', { params: { dinozId: newLeader.id, userId } });
		}
		await assertNoActiveMtDungeon(userId, [dinozId, currentLeader.id], tx);
		assertDinozAvailableForGroup(newLeader);
		const newLeaderHasFearFactor = newLeader.items.some(i => i.itemId === Item.FEAR_FACTOR);
		const newLeaderHasBrave = newLeader.skills.some(s => s.skillId === Skill.BRAVE);
		const maxFollowers = getMaxFollowers(newLeader, newLeaderHasFearFactor);
		if (currentLeader.followers.length > maxFollowers)
			throw new ExpectedError('maxFollowers', { params: { maxFollowers } });
		const allOtherMembers = [currentLeader, ...currentLeader.followers.filter(f => f.id !== newLeader.id)];
		for (const member of allOtherMembers) {
			const memberHasBrave = member.skills.some(s => s.skillId === Skill.BRAVE);
			const memberHasTrouillometre = member.items.some(i => i.itemId === Item.FEAR_FACTOR);
			if (newLeaderHasBrave || memberHasBrave) {
				if (newLeaderHasBrave && !newLeaderHasFearFactor) throw new ExpectedError('dinozCannotFollowBrave');
				if (memberHasBrave && !memberHasTrouillometre) throw new ExpectedError('dinozCannotFollowBrave');
				if (!haveElementAffinity(newLeader.raceId, member.raceId)) {
					throw new ExpectedError('dinozCannotFollowSharedElement');
				}
			}
		}
		const detached = await tx.dinoz.updateMany({
			where: { id: newLeader.id, userId, leaderId: currentLeader.id, state: newLeader.state, life: newLeader.life },
			data: { leaderId: null }
		});
		if (detached.count !== 1) throw new ExpectedError('invalidDinozState');
		const linked = await tx.dinoz.updateMany({
			where: {
				id: currentLeader.id,
				userId,
				leaderId: currentLeader.leaderId,
				state: currentLeader.state,
				life: currentLeader.life
			},
			data: { leaderId: newLeader.id }
		});
		if (linked.count !== 1) throw new ExpectedError('invalidDinozState');
		const remainingFollowerIds = currentLeader.followers.filter(f => f.id !== newLeader.id).map(f => f.id);
		if (remainingFollowerIds.length > 0) {
			const moved = await tx.dinoz.updateMany({
				where: { id: { in: remainingFollowerIds }, userId, leaderId: currentLeader.id },
				data: { leaderId: newLeader.id }
			});
			if (moved.count !== remainingFollowerIds.length) throw new ExpectedError('invalidDinozState');
		}
	});
}
