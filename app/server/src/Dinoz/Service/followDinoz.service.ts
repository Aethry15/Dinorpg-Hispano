import { Item } from '@dinorpg/core/models/items/itemList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { getMaxFollowers, haveElementAffinity } from '@dinorpg/core/utils/dinozUtils.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { assertDinozAvailableForGroup } from '../../utils/dinoz/assertDinozAvailableForGroup.js';
import { toDinozFiche } from '../../utils/dinoz/dinozFiche.mapper.js';
import { assertDinozNotConcentratingTx } from '../Controller/concentrationDinoz.controller.js';
import { getDinozFicheRequest } from '../Controller/getDinozFiche.controller.js';

type Params = {
	id: string;
	targetId: string;
};

export async function followDinoz(req: FastifyRequest<{ Params: Params }>, _reply: FastifyReply) {
	const userId = req.user.id;
	const dinozId = Number(req.params.id);
	const leaderId = Number(req.params.targetId);
	await withUserGameplayTransaction(userId, async tx => {
		const [followerUser, leaderUser] = await Promise.all([
			getDinozFicheRequest(dinozId, userId, tx),
			getDinozFicheRequest(leaderId, userId, tx)
		]);
		if (!followerUser || !leaderUser) {
			throw new ExpectedError('userNotFound', { params: { userId } });
		}
		if (dinozId === leaderId) throw new ExpectedError('Cannot follow itself');
		const dinoz = followerUser.dinoz.find(d => d.id === dinozId);
		const leader = leaderUser.dinoz.find(d => d.id === leaderId);
		if (!dinoz || !leader)
			throw new ExpectedError('dinozNotFound', { params: { dinozId: !dinoz ? dinozId : leaderId } });
		if (dinoz.canRename || leader.canRename) throw new ExpectedError('Dinoz has to be named.');
		assertDinozAvailableForGroup(dinoz);
		assertDinozAvailableForGroup(leader);
		const leaderFiche = toDinozFiche(leaderUser, leader.id);
		const leaderHasFearFactor = leaderFiche.items.includes(Item.FEAR_FACTOR);
		const max = getMaxFollowers(leaderFiche, leaderHasFearFactor);
		if (leader.followers.length >= max) throw new ExpectedError('maxFollowers');
		if (dinoz.leaderId || dinoz.followers.length > 0)
			throw new ExpectedError('Dinoz is already following another dinoz.');
		const dinozHasBrave = dinoz.skills.some(s => s.skillId === Skill.BRAVE);
		const dinozHasTrouillometre = dinoz.items.some(i => i.itemId === Item.FEAR_FACTOR);
		const leaderHasBrave = leader.skills.some(s => s.skillId === Skill.BRAVE);
		const leaderHasTrouillometre = leader.items.some(i => i.itemId === Item.FEAR_FACTOR);
		if (dinozHasBrave || leaderHasBrave) {
			const sharedElement = haveElementAffinity(dinoz.raceId, leader.raceId);
			if ((dinozHasBrave && !dinozHasTrouillometre) || (leaderHasBrave && !leaderHasTrouillometre)) {
				throw new ExpectedError('dinozCannotFollowBrave');
			}
			if (!sharedElement) throw new ExpectedError('dinozCannotFollowSharedElement');
		}
		if (dinoz.placeId !== leader.placeId) throw new ExpectedError('Dinoz should be at the same place.');
		await assertNoActiveMtDungeon(userId, [dinozId, leaderId], tx);
		await assertDinozNotConcentratingTx(tx, dinozId);
		await assertDinozNotConcentratingTx(tx, leaderId);
		const changed = await tx.dinoz.updateMany({
			where: {
				id: dinozId,
				userId,
				state: null,
				life: { gt: 0 },
				placeId: dinoz.placeId,
				leaderId: null,
				followers: { none: {} }
			},
			data: { leaderId }
		});
		if (changed.count !== 1) throw new ExpectedError('invalidDinozState');
	});
}
