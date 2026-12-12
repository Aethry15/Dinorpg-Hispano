import { CLAN_EGG_DEMON_RANKS, clanEggLifeBonus } from '@dinorpg/core/models/clan/clanEgg.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { getRace } from '@dinorpg/core/utils/dinozUtils.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { Role } from '../../../../prisma/client.js';
import { DinozState, type Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';
import { removeItemFromDinoz } from '../../Inventory/Controller/removeItemFromDinoz.controller.js';
import { computeUSkillsForUser } from '../../Level/Controller/applySkillEffect.controller.js';
import { updatePoints } from '../../Ranking/Controller/updatePoints.js';
import { removeMoney } from '../../User/Controller/money.controller.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { reincarnateDinoz } from '../../utils/dinoz/level.mapper.js';
import {
	removeAllSkillFromDinoz,
	removeAllUnlockableSkillsFromDinoz
} from '../Controller/addMultipleSkill.controller.js';
import { addSkillToDinoz } from '../Controller/addSkillToDinoz.controller.js';
import { addStatusToDinoz, removeAllStatusFromDinoz } from '../Controller/dinozStatus.controller.js';
import { getDinozToReincarnate, removeAllMissionsFromDinoz } from '../Controller/getDinozToReincarnate.controller.js';
import { updateDinoz } from '../Controller/updateDinoz.controller.js';
import { assertNoDemyomCurseTx } from '../demyomCurseRestriction.js';

type Params = {
	id: string;
};

type ReincarnateRequest = FastifyRequest<{
	Params: Params;
	Body: {
		keepSeed?: boolean;
	};
}>;

async function reincarnateTx(tx: Prisma.TransactionClient, req: ReincarnateRequest) {
	const dinozId = +req.params.id;
	const authed = req.user;
	const keepSeed = req.body?.keepSeed ?? false;
	const dinoz = await getDinozToReincarnate(dinozId, tx);
	if (!dinoz) {
		throw new ExpectedError('dinozNotFound', {
			params: {
				dinozId
			}
		});
	}
	/*
	 * La réincarnation modifie beaucoup
	 * d'état lié au compte.
	 *
	 * Il est donc indispensable de vérifier
	 * l'ownership avant toute mutation.
	 */
	if (dinoz.userId !== authed.id) {
		throw new ExpectedError('dinozDoesNotBelongToUser', {
			params: {
				dinozId,
				userId: authed.id
			}
		});
	}
	await assertNoDemyomCurseTx(tx, authed.id, 'reincarnate', dinozId);
	const currentState = await tx.dinoz.findUnique({ where: { id: dinozId }, select: { state: true } });
	if (currentState?.state === DinozState.clinic) {
		throw new ExpectedError('clinic.treatmentInProgress', { statusCode: 409 });
	}
	if (
		!dinoz.skills.some(s => s.skillId === Skill.REINCARNATION) ||
		dinoz.level < 40 ||
		dinoz.status.some(
			s => s.statusId === DinozStatusId.REINCARNATION || s.statusId === DinozStatusId.SPECIAL_REINCARNATION
		)
	) {
		throw new ExpectedError('reincarnationNotPossible', {
			params: {
				id: dinozId
			}
		});
	}
	const race = getRace(dinoz.raceId);
	const user = await tx.user.findUnique({
		where: {
			id: authed.id
		},
		select: {
			role: true,
			keepSeedReincarnationCount: true
		}
	});
	if (!user) {
		throw new ExpectedError('userNotFound');
	}
	/*
	 * Toutes les validations prévisibles
	 * doivent avoir lieu AVANT de modifier
	 * équipements, Dinoz ou quota.
	 */
	if (
		keepSeed &&
		user.role !== Role.ADMIN &&
		user.keepSeedReincarnationCount >= gameConfig.dinoz.maxKeepSeedReincarnations
	) {
		throw new ExpectedError('keepSeedReincarnationLimitReached', {
			params: {
				limit: gameConfig.dinoz.maxKeepSeedReincarnations
			}
		});
	}
	if (keepSeed) {
		await removeMoney(authed.id, Math.round(race.price * dinoz.level ** 0.5), tx);
		await tx.user.update({
			where: {
				id: authed.id
			},
			data: {
				keepSeedReincarnationCount: {
					increment: 1
				}
			}
		});
	} else {
		await tx.user.update({
			where: {
				id: authed.id
			},
			data: {
				classicReincarnationCount: {
					increment: 1
				}
			}
		});
	}
	/*
	 * À partir d'ici la réincarnation
	 * est validée.
	 */
	for (const item of dinoz.items) {
		await removeItemFromDinoz(dinoz.id, item.itemId, tx);

		await addItemToInventory(authed.id, item.itemId, 1, tx);
	}
	const egg = await tx.dinoz.findUnique({ where: { id: dinoz.id }, select: { clanEggRank: true } });
	await updateDinoz(
		dinoz.id,
		reincarnateDinoz(
			race,
			dinoz.display,
			keepSeed,
			dinoz.seed,
			clanEggLifeBonus(egg?.clanEggRank),
			CLAN_EGG_DEMON_RANKS.some(rank => rank === egg?.clanEggRank) && race.isDemon
		),
		tx
	);
	/*
	 * Les anciennes compétences doivent
	 * être supprimées avant de restaurer
	 * les compétences natives de race.
	 */
	await removeAllSkillFromDinoz(dinoz.id, tx);
	for (const skill of race.skillId ?? []) {
		await addSkillToDinoz(dinoz.id, skill, true, tx);
	}
	await removeAllStatusFromDinoz(dinoz.id, tx);
	await removeAllMissionsFromDinoz(dinoz.id, tx);
	await removeAllUnlockableSkillsFromDinoz(dinoz.id, tx);
	await updatePoints(authed.id, -dinoz.level, tx);
	await computeUSkillsForUser(authed.id, tx);
	/*
	 * Ce statut empêche une nouvelle
	 * réincarnation du même cycle.
	 */
	const statusToApply = keepSeed ? DinozStatusId.SPECIAL_REINCARNATION : DinozStatusId.REINCARNATION;
	await addStatusToDinoz(dinozId, statusToApply, tx);
}

export async function reincarnate(req: ReincarnateRequest, _reply: FastifyReply) {
	return withUserGameplayTransaction(req.user.id, async tx => {
		await assertNoActiveMtDungeon(req.user.id, [Number(req.params.id)], tx);
		return reincarnateTx(tx, req);
	});
}
