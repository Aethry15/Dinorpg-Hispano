import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { GameLogType, type Prisma } from '../../../../prisma/index.js';
import type { getDinozFightDataRequest } from '../../Dinoz/Controller/getDinozFight.controller.js';
import { useStoredAction } from '../../Dinoz/Controller/updateDinoz.controller.js';
import { createGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { incrementUserStat } from '../../Stats/stats.service.js';
import { refreshTutorialProgressTx } from '../../Tutorial/Controller/tutorial.controller.js';
import { calculateFightVsMonsters, rewardSpecialFightVsMonstersTx } from './fight.service.js';

type TowerUser = NonNullable<Awaited<ReturnType<typeof getDinozFightDataRequest>>>;

export async function settleTowerGuardianFight(
	tx: Prisma.TransactionClient,
	user: TowerUser,
	team: TowerUser['dinoz'],
	dinozId: number,
	autoReequip?: boolean
) {
	const arena = PlaceEnum.TOUR_SOMBRE;
	if (
		!team.some(member => member.id === dinozId) ||
		team.some(
			member =>
				member.userId !== user.id ||
				member.placeId !== arena ||
				(member.id === dinozId ? member.leaderId !== null : member.leaderId !== dinozId)
		)
	) {
		throw new ExpectedError('noFight');
	}
	const monsters = [bossList[Boss.TOWER_GUARDIAN]];
	const fight = calculateFightVsMonsters(team, user, arena, monsters);
	const result: FightResult = await rewardSpecialFightVsMonstersTx(tx, team, monsters, fight, arena, user, {
		autoReequip
	});
	const teamDinozIds = team.map(member => member.id);
	const destination = result.result ? PlaceEnum.MARAIS_COLLANT : arena;
	if (result.result) {
		await tx.dinozStatus.createMany({
			data: teamDinozIds.map(id => ({ dinozId: id, statusId: DinozStatusId.SYLVENOIRE_KEY })),
			skipDuplicates: true
		});
		result.statusReward = DinozStatusId.SYLVENOIRE_KEY;
		const encounteredMonsters = result.fighters
			.filter(fighter => fighter.type === FighterType.MONSTER || fighter.type === FighterType.BOSS)
			.map(fighter => ({ id: fighter.id, type: fighter.type, name: fighter.name }));
		await createGameLog(
			{
				type: GameLogType.Fight,
				userId: user.id,
				userNameSnapshot: user.name,
				dinozId,
				metadata: {
					fromPlaceId: arena,
					toPlaceId: destination,
					result: true,
					teamDinozIds,
					monsterCount: encounteredMonsters.length,
					monsters: encounteredMonsters
				}
			},
			tx
		);
		await incrementUserStat(StatTracking.KILL_M, user.id, result.monsterKillCount ?? encounteredMonsters.length, tx);
	}
	const updated = await tx.dinoz.updateMany({
		where: { id: { in: teamDinozIds }, userId: user.id },
		data: { fight: false, placeId: destination }
	});
	if (updated.count !== team.length) throw new ExpectedError('noFight');
	await useStoredAction(teamDinozIds, tx);
	await incrementUserStat(StatTracking.MOVES, user.id, 1, tx);
	await refreshTutorialProgressTx(tx, { userId: user.id, dinozId });
	await createGameLog(
		{
			type: GameLogType.Move,
			userId: user.id,
			userNameSnapshot: user.name,
			dinozId,
			values: ['1'],
			metadata: { fromPlaceId: arena, toPlaceId: destination, teamDinozIds, fightTriggered: result.result }
		},
		tx
	);
	return { ...result, place: destination, background: placeListv2[PlaceEnum.TOUR_SOMBRE_ENTREE].background };
}
