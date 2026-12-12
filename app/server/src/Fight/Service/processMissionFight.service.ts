import { MapZone } from '@dinorpg/core/models/enums/MapZone.js';
import type { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightText } from '@dinorpg/core/models/fight/fightDialog.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FighterRecap, FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import type { MissionFightActionGoal, MissionFightGoal } from '@dinorpg/core/models/missions/missionGoal.js';
import { MissionMonsterKey } from '@dinorpg/core/models/missions/missionKey.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import { getDinozFightDataRequest } from '../../Dinoz/Controller/getDinozFight.controller.js';
import {
	calculateFightVsMonsters,
	generateMonsterList,
	rewardFightVsMonsters,
	rewardSpecialFightVsMonstersTx
} from './fight.service.js';

type StartMissionGoalFightInput = {
	userId: string;
	dinozId: number;
	goal: MissionFightGoal | MissionFightActionGoal;
	autoReequip?: boolean;
	disableCapture?: boolean;
};

function getMissionMonsterKeys(goal: MissionFightGoal | MissionFightActionGoal) {
	if (goal.type === 'FIGHT') {
		return goal.monsterKeys;
	}
	return goal.fightAction.monsterKeys ?? [];
}

function getMissionAllyKeys(goal: MissionFightGoal | MissionFightActionGoal) {
	if (goal.type === 'FIGHT') {
		return goal.allyKeys;
	}
	return goal.fightAction.allyKeys ?? [];
}

function getMissionFightPlace(goal: MissionFightGoal | MissionFightActionGoal, fallbackPlace: number) {
	if (goal.type === 'FIGHT_ACTION') {
		return goal.fightAction.place ?? fallbackPlace;
	}
	return fallbackPlace;
}

function resolveMissionFightSpeakerFid(fighters: FighterRecap[], monsterKey?: MissionMonsterKey | null): number | null {
	if (!monsterKey) {
		return null;
	}
	const monster = monsterByKey[monsterKey];
	if (!monster) {
		return null;
	}
	const speaker = fighters.find(
		fighter =>
			(fighter.type === FighterType.MONSTER || fighter.type === FighterType.BOSS) && fighter.name === monster.name
	);
	return speaker?.id ?? null;
}

function buildMissionStartText(
	fighters: FighterRecap[],
	beginText?: string | null,
	beginMonsterKey?: MissionMonsterKey | null
): FightText | undefined {
	if (!beginText) {
		return undefined;
	}
	const speakerFid = resolveMissionFightSpeakerFid(fighters, beginMonsterKey);
	if (speakerFid !== null) {
		return {
			type: 'talk',
			text: beginText,
			speakerFid
		};
	}
	return {
		type: 'message',
		text: beginText
	};
}

export async function processMissionFight(
	input: StartMissionGoalFightInput,
	pepperTx?: Prisma.TransactionClient
): Promise<FightResult> {
	const user = await getDinozFightDataRequest(input.dinozId, input.userId, pepperTx);
	if (!user) {
		throw new ExpectedError('userNotFound', { params: { userId: input.userId } });
	}
	const dinozData = user.dinoz.find(dinoz => dinoz.id === input.dinozId);
	if (!dinozData) {
		throw new ExpectedError('dinozNotFound', { params: { id: input.dinozId } });
	}
	const team = user.dinoz.filter(dinoz => dinoz.life > 0 && dinoz.state === null);
	if (
		pepperTx &&
		(dinozData.leaderId !== null ||
			team.some(member => member.placeId !== dinozData.placeId || member.canRename || member.concentration))
	)
		throw new ExpectedError('unavailableDinoz', { statusCode: 409 });
	const place = getMissionFightPlace(input.goal, dinozData.placeId);
	const isOffIslandMouktizLesson =
		pepperTx !== undefined &&
		input.goal.type === 'FIGHT_ACTION' &&
		input.goal.fightAction.actionKey?.startsWith('mcapt3-') &&
		placeListv2[place as PlaceEnum]?.map !== MapZone.ILEMONSTRE;
	const monsterKeys = getMissionMonsterKeys(input.goal);
	const allyKeys = getMissionAllyKeys(input.goal);
	const fixedMonsters = monsterKeys.map(monsterKey => {
		const monster = monsterByKey[monsterKey];
		if (!monster) {
			throw new ExpectedError(`Unknown mission monster key "${monsterKey}".`);
		}
		// Pepper's off-island lesson retains its existing combat XP.
		return isOffIslandMouktizLesson && monster.id === Monster.MOUKTIZ ? { ...monster, xp: 10 } : monster;
	});
	const allies = (allyKeys ?? []).map(allyKey => {
		const ally = monsterByKey[allyKey];
		if (!ally) {
			throw new ExpectedError(`Unknown mission ally key "${allyKey}".`);
		}
		return ally;
	});

	const monsters =
		pepperTx && input.goal.type === 'FIGHT_ACTION' && input.goal.fightAction.monsterKeys === undefined
			? await generateMonsterList(team, place, input.dinozId, undefined, pepperTx)
			: fixedMonsters;
	const fightResult = calculateFightVsMonsters(
		team,
		user,
		place,
		monsters,
		undefined,
		allies,
		input.disableCapture ? { canUseCapture: false } : undefined
	);
	const rewardOptions = {
		disableGoldReward: false,
		autoReequip: input.autoReequip
	};
	const result = pepperTx
		? await rewardSpecialFightVsMonstersTx(pepperTx, team, monsters, fightResult, place, user, rewardOptions)
		: await rewardFightVsMonsters(team, monsters, fightResult, place, user, rewardOptions);

	if (input.goal.type === 'FIGHT_ACTION') {
		const outcomeText = result.result ? input.goal.fightAction.winText : input.goal.fightAction.lostText;

		return {
			...result,
			source: 'mission',
			background: input.goal.fightAction.background ?? undefined,
			startText: buildMissionStartText(
				result.fighters,
				input.goal.fightAction.beginText,
				input.goal.fightAction.beginMonsterKey
			),
			endText: outcomeText
				? {
						type: 'message',
						text: outcomeText
					}
				: undefined
		};
	}
	return {
		...result,
		source: 'mission'
	};
}
