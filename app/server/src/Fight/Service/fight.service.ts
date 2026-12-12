/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-be/src/business/fightService.ts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors from 2026-02-09 through 2026-08-04.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { DinozItems } from '@dinorpg/core/models/dinoz/dinozItems.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { ItemType } from '@dinorpg/core/models/enums/ItemType.js';
import { MapZone } from '@dinorpg/core/models/enums/MapZone.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import {
	FightOutcome,
	FightProcessResult,
	type FightResult,
	type PublicFightOutcome
} from '@dinorpg/core/models/fight/fightResult.js';
import { FightRewardOptions } from '@dinorpg/core/models/fight/fightReward.js';
import { ActiveGameEvent, GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { MissionKillGoal } from '@dinorpg/core/models/missions/missionGoal.js';
import { isAuthorizedCaptureSpecies } from '@dinorpg/core/models/monster/captureCatalog.js';
import { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { getMonsterKeyById } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2, SWAMP_FOG_DAYS } from '@dinorpg/core/models/place/placeListv2.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { calculatePvExp, getCombatZoneXpMultiplier, getMaxXp } from '@dinorpg/core/utils/dinozUtils.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { Dinoz, DinozMissions, DinozSkills, DinozStatus, GameLogType, Prisma, User } from '../../../../prisma/index.js';
import { getCompletedClanActionKeys } from '../../Clan/Service/completedClanActionKeys.service.js';
import gameConfig from '../../config/game.config.js';
import {
	assertDinozNotConcentrating,
	assertDinozNotConcentratingTx
} from '../../Dinoz/Controller/concentrationDinoz.controller.js';
import { createCatch, removeCatch, updateCatch } from '../../Dinoz/Controller/dinozCatches.controller.js';
import { addStatusToDinoz, removeStatusFromDinoz } from '../../Dinoz/Controller/dinozStatus.controller.js';
import { getDinozFightDataRequest } from '../../Dinoz/Controller/getDinozFight.controller.js';
import { updateDinoz, useStoredAction } from '../../Dinoz/Controller/updateDinoz.controller.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { boostChristmasEncounter } from '../../Events/Service/christmasEncounter.service.js';
import { getUserEventTracking, incrementUserEventProgression } from '../../Events/Service/eventTracking.service.js';
import { drawValentineRewards } from '../../Events/Service/valentineRewards.service.js';
import { getActiveGameEvents } from '../../GameEvent/Service/gameEvent.service.js';
import {
	createGameLog,
	type CreateGameLogInput,
	safeCreateGameLog
} from '../../Gamelog/Controller/gamelog.controller.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';
import { addItemToDinoz } from '../../Inventory/Controller/addItemToDinoz.controller.js';
import { dischargeDinozScale } from '../../Inventory/Controller/dischargeDinozScale.controller.js';
import { removeItem } from '../../Inventory/Controller/removeItem.controller.js';
import { removeItemFromDinoz } from '../../Inventory/Controller/removeItemFromDinoz.controller.js';
import {
	advanceDinozMissionOnFightWon,
	advanceDinozMissionOnMove,
	advanceGroupDinozMissionsOnFightWon
} from '../../Mission/Controller/mission.progress.js';
import { resolveCurrentMission } from '../../Mission/Service/missionCurrent.service.js';
import {
	ActiveMonsterHunt,
	getActiveMonsterHunt,
	getMonsterHuntDailyKills,
	rewardMonsterHuntFight
} from '../../MonsterHunt/Controller/monsterHunt.controller.js';
import { prisma } from '../../prisma.js';
import { advanceMerguezScenarioOnMerguezUsedTx } from '../../Scenario/Controller/merguezScenario.controller.js';
import { readMonislScenarioState } from '../../Scenario/Service/monislScenarioState.service.js';
import { incrementUserStat } from '../../Stats/stats.service.js';
import { addMoney, removeMoney } from '../../User/Controller/money.controller.js';
import { withUserGameplayLock, withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { calculateXPBonus, isAlive } from '../../utils/dinoz/dinozFiche.mapper.js';
import { generateString, getRandomNumber } from '../../utils/dinoz/displayDinoz.js';
import { calculateFightVsMonsters as calculateMonsterCombat } from '../../utils/fight/calculateFightVsMonsters.js';
import { DinozToGetFighter, FightConfiguration, FightRules } from '../../utils/fight/fight.mapper.js';
import generateFight from '../../utils/fight/generateFight.js';
import getFighters from '../../utils/fight/getFighters.js';
import randomBetween from '../../utils/fight/randomBetween.js';
import weightedRandom from '../../utils/fight/weightedRandom.js';
import { createXorShift32, hashStringToInt } from '../../utils/prng.js';
import type { ProcessFightInput, ProcessFightParams } from '../Schema/fight.schema.js';
import { resolveClinicFightBackground } from './clinicFightBackground.service.js';
import { requireStoredFightReceipt } from './fightReceipt.service.js';
import { getTriggeredMovementFights, movementListener } from './movementListener.service.js';

const PUBLIC_FIGHT_OUTCOMES = {
	[FightOutcome.AttackerWin]: 'victory',
	[FightOutcome.DefenderWin]: 'defeat',
	[FightOutcome.Tie]: 'tie',
	[FightOutcome.Timeout]: 'timeout'
} as const satisfies Record<FightOutcome, PublicFightOutcome>;

/**
 * @summary Process a fight
 * @param req
 * @return FightResult
 */
export async function processFight(
	req: FastifyRequest<{ Body: ProcessFightInput; Params: ProcessFightParams }>,
	reply: FastifyReply
) {
	const { dinozId, autoReequip, operationId, mode } = req.body;
	if (req.params.id !== dinozId) throw new ExpectedError('request.invalid');
	const userId = req.user.id;
	const settlement =
		mode === 'ordinary'
			? await settleOrdinaryDirectFight(userId, req.body)
			: await withUserGameplayLock(userId, async () => {
					// Explicit opt-in keeps an uncertain special request from becoming an ordinary fight on retry.
					const existing = await prisma.directFightReceipt.findUnique({
						where: { operationId },
						select: { operationId: true }
					});
					if (existing) throw new ExpectedError('fightOperationConflict', { statusCode: 409 });
					await assertNoActiveMtDungeon(userId, [dinozId]);
					const context = await readDirectFight(userId, dinozId);
					const { user, team, active, unavailable, clinicClanActionKeys } = context;
					if (!getTriggeredMovementFights(team, active.placeId, dinozId).length) throw new ExpectedError('noFight');
					for (const member of unavailable) await updateDinoz(member.id, { leader: { disconnect: true } });
					const fight = await movementListener(user, team, active.placeId, dinozId, { autoReequip });
					if (!fight) throw new ExpectedError('noFight');
					finishClinicFightBackground(fight, clinicClanActionKeys);
					return { result: fight, completed: await finishDirectFight(fight, context) };
				});
	if (!settlement.completed) return reply.send(settlement.result);
	const { fight, placeId, teamSize, monsterKillCount } = settlement.completed;

	// Operational telemetry: no call until the ordinary settlement has committed.
	req.log.info(
		{
			category: 'fight',
			action: 'fight_completed',
			source: 'direct',
			userId,
			dinozId,
			placeId,
			teamSize,
			won: fight.result,
			monsterCount: monsterKillCount,
			requestId: req.id
		},
		'Fight completed'
	);
	return reply.send(settlement.result);
}

async function readDirectFight(userId: string, dinozId: number, tx?: Prisma.TransactionClient) {
	const user = await getDinozFightDataRequest(dinozId, userId, tx);
	if (!user) throw new ExpectedError('userNotFound', { params: { id: userId } });
	const active = user.dinoz.find(dinoz => dinoz.id === dinozId);
	if (!active) throw new ExpectedError('dinozNotFound', { params: { id: dinozId } });
	if (tx) await assertDinozNotConcentratingTx(tx, dinozId);
	else await assertDinozNotConcentrating(dinozId);
	if (
		gameConfig.world.disableSwampFightRules &&
		SWAMP_FOG_DAYS.includes(new Date().getDay()) &&
		active.placeId === PlaceEnum.MARAIS_COLLANT
	)
		throw new ExpectedError('noFight');
	if (active.canRename) throw new ExpectedError('Dinoz has to be named.');
	if (active.state !== null) throw new ExpectedError('Dinoz is not able to fight.');
	const unavailable = user.dinoz.filter(dinoz => dinoz.life <= 0 || dinoz.state !== null);
	const team = orderFightTeamByActiveDinoz(
		user.dinoz.filter(dinoz => dinoz.life > 0 && dinoz.state === null),
		dinozId
	);
	if (team.some(dinoz => !dinoz.fight)) throw new ExpectedError('missingIrma');
	if (!isAlive(active)) throw new ExpectedError('dead');
	const clinicClanActionKeys =
		active.placeId === PlaceEnum.CLINIQUE ? await getCompletedClanActionKeys(tx ?? prisma, userId) : [];
	return { user, active, team, unavailable, clinicClanActionKeys };
}

function finishClinicFightBackground(fight: FightResult, keys: Awaited<ReturnType<typeof getCompletedClanActionKeys>>) {
	if (fight.place === PlaceEnum.CLINIQUE && !fight.background) {
		fight.background = resolveClinicFightBackground(fight.place, keys, fight.background);
	}
}

async function finishDirectFight(
	fight: FightResult,
	{ user, active, team }: Awaited<ReturnType<typeof readDirectFight>>,
	tx?: Prisma.TransactionClient
) {
	if (tx) {
		const used = await tx.dinoz.updateMany({
			where: {
				id: { in: team.map(member => member.id) },
				userId: user.id,
				placeId: active.placeId,
				state: null,
				fight: true,
				OR: [{ id: active.id, leaderId: null }, { leaderId: active.id }]
			},
			data: { fight: false }
		});
		if (used.count !== team.length) throw new ExpectedError('noFight');
	} else {
		for (const member of team) await updateDinoz(member.id, { fight: false });
	}
	await useStoredAction(
		team.map(member => member.id),
		tx
	);
	const monsterKillCount =
		fight.monsterKillCount ??
		fight.fighters.filter(fighter => fighter.type === FighterType.MONSTER || fighter.type === FighterType.BOSS).length;
	if (fight.result) await incrementUserStat(StatTracking.KILL_M, user.id, monsterKillCount, tx);
	const log: CreateGameLogInput = {
		type: fight.result ? GameLogType.FightWon : GameLogType.FightLost,
		userId: user.id,
		dinozId: active.id,
		dinozNameSnapshot: active.name,
		values: ['1'],
		metadata: { source: 'direct', monsterCount: monsterKillCount }
	};
	if (tx) await createGameLog(log, tx);
	else void safeCreateGameLog(log);
	return { fight, placeId: active.placeId, teamSize: team.length, monsterKillCount };
}

async function settleOrdinaryDirectFight(userId: string, { operationId, dinozId, autoReequip }: ProcessFightInput) {
	for (let attempt = 0; ; attempt++) {
		try {
			return await withUserGameplayTransaction(
				userId,
				async tx => {
					// A receipt stays with the original account, even after a sale or deletion of the Dinoz.
					const existing = await tx.directFightReceipt.findUnique({ where: { operationId } });
					if (existing) {
						if (
							existing.result &&
							typeof existing.result === 'object' &&
							('monislGrotox' in existing.result || 'towerGuardian' in existing.result)
						)
							throw new ExpectedError('fightOperationConflict', { statusCode: 409 });
						if (existing.userId !== userId || existing.dinozId !== dinozId || existing.autoReequip !== autoReequip)
							throw new ExpectedError('fightOperationConflict', { statusCode: 409 });
						return { result: requireStoredFightReceipt(existing.result), completed: null };
					}
					// The SERIALIZABLE snapshot may precede a wait on the account lock.
					// Check committed membership on a fresh connection after acquiring that lock.
					await assertNoActiveMtDungeon(userId, [dinozId]);
					const context = await readDirectFight(userId, dinozId, tx);
					const { user, active, team, unavailable, clinicClanActionKeys } = context;
					if (getTriggeredMovementFights(team, active.placeId, dinozId).length)
						throw new ExpectedError('directFightSpecial', { statusCode: 409 });
					if (
						active.userId !== userId ||
						active.leaderId !== null ||
						team.some(
							member =>
								member.userId !== userId ||
								member.placeId !== active.placeId ||
								(member.id !== active.id && member.leaderId !== active.id)
						)
					)
						throw new ExpectedError('noFight');
					for (const member of team) {
						if (member.id !== active.id) await assertDinozNotConcentratingTx(tx, member.id);
					}
					const detached = await tx.dinoz.updateMany({
						where: { id: { in: unavailable.map(member => member.id) }, userId, leaderId: active.id },
						data: { leaderId: null }
					});
					if (detached.count !== unavailable.length) throw new ExpectedError('noFight');

					const fight = await fightMonstersAtPlace(team, active.placeId, user, { autoReequip }, tx);
					finishClinicFightBackground(fight, clinicClanActionKeys);
					const completed = await finishDirectFight(fight, context, tx);
					const result = JSON.parse(JSON.stringify(fight)) as Prisma.InputJsonObject;
					const saved = await tx.directFightReceipt.createMany({
						data: { operationId, userId, dinozId, autoReequip, result },
						skipDuplicates: true
					});
					if (saved.count !== 1) throw new ExpectedError('fightOperationConflict', { statusCode: 409 });
					return { result, completed };
				},
				{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
			);
		} catch (error) {
			if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
			if (attempt >= 2) throw new ExpectedError('fightOperationRetry', { statusCode: 503 });
		}
	}
}

/**
 * @summary Calculates a fight against monsters at a given place, award
 *
 * This method generates the list of monsters encountered by the group.
 * The group of Dinoz will earn experience and gold.
 * The monsters are considered the defending team and in case of draw, the monsters (defenders) are considered as winners.
 *
 * @returns FightProcessResult
 **/
type DinozToCheckMissionFight = {
	id: number;
	placeId: PlaceEnum | null;
	missions: Pick<DinozMissions, 'id' | 'missionKey' | 'progression' | 'tracking' | 'isCompleted'>[];
};
type FightMonstersAtPlaceOptions = FightRewardOptions & {
	missionMoveDinozIds?: number[];
	missionKillDinozIds?: number[];
	missionSourceDinozId?: number;
};
export async function fightMonstersAtPlace(
	team: (DinozToGetFighter & DinozToRewardFight & DinozToCheckMissionFight)[],
	placeId: PlaceEnum,
	user: Pick<User, 'id' | 'teacher' | 'cooker'> & { clanId?: number | null } & {
		items: { itemId: number; quantity: number }[];
	},
	options: FightMonstersAtPlaceOptions = {},
	tx?: Prisma.TransactionClient
) {
	const dayOfWeek = new Date().getDay();
	let monsters = await generateMonsterList(team, placeId, options.missionSourceDinozId, undefined, tx);
	// Marais Collant - No fights days.
	if (
		gameConfig.world.disableSwampFightRules &&
		SWAMP_FOG_DAYS.includes(dayOfWeek) &&
		placeId === PlaceEnum.MARAIS_COLLANT
	) {
		monsters = [];
	}
	let monislOutpostGuardCount = 0;
	// The patrol reacts to fighting at its outpost. A battle en route starts before the group is there.
	if (
		placeId === PlaceEnum.AVANT_POSTE_VEGETOX &&
		team.every(dinoz => dinoz.placeId === placeId) &&
		gameConfig.world.activeFeatures.includes('monisl')
	) {
		const scenario = await readMonislScenarioState(tx ?? prisma, user.id);
		if (scenario.progression < 17) {
			monislOutpostGuardCount = team.length;
			monsters = [...monsters, ...team.map(() => monsterList[Monster.VEGETOX_GUARD])];
		}
	}
	const fightResult = calculateFightVsMonsters(team, user, placeId, monsters, undefined, undefined, {
		monislOutpostGuardCount
	});
	const result = await settleFightRewards(
		tx ?? null,
		team,
		monsters,
		fightResult,
		placeId,
		user,
		fightResult.monislOutpostExpelled ? { ...options, xpMultiplier: 0 } : options
	);
	// Progression des missions après une victoire.
	const winner = fightResult.outcome === FightOutcome.AttackerWin;
	if (winner) {
		const defeatedMonsterKeys = monsters
			.map(monster => getMonsterKeyById(monster.id))
			.filter((key): key is NonNullable<typeof key> => key !== null);

		const missionMoveDinozIds = options.missionMoveDinozIds ?? [];
		// Par défaut, tous les membres du groupe participent
		// à la répartition des objectifs KILL.
		const missionKillDinozIds = options.missionKillDinozIds ?? team.map(dinoz => dinoz.id);
		if (missionMoveDinozIds.length > 0 || (defeatedMonsterKeys.length > 0 && missionKillDinozIds.length > 0)) {
			const transactionalLogs = tx !== undefined;
			const advanceMissions = async (tx: Prisma.TransactionClient) => {
				// Les objectifs AT restent individuels.
				for (const dinozId of missionMoveDinozIds) {
					await advanceDinozMissionOnMove(tx, {
						dinozId,
						place: placeId
					});
				}
				// Les objectifs KILL sont maintenant répartis
				// entre les membres du groupe.
				if (defeatedMonsterKeys.length > 0 && missionKillDinozIds.length > 0) {
					await advanceGroupDinozMissionsOnFightWon(tx, {
						dinozIds: missionKillDinozIds,
						defeatedMonsterKeys,
						place: placeId,
						transactionalLogs,
						zone: placeListv2[placeId]?.map
					});
				}
			};
			if (tx) await advanceMissions(tx);
			else await prisma.$transaction(advanceMissions);
		}
	}
	return result;
}

/**
 * @summary Calculates a fight against monsters
 * If a seed is provided, the fight will be played using said seed. If not a seed will be generated.
 * Rules are:
 * - capture is authorized
 * - stats are disabled
 *
 * The monsters are considered the defending team and in case of draw, the monsters (defenders) are considered as winners.
 *
 * @returns FightProcessResult
 **/
export function calculateFightVsMonsters(
	...[team, user, place, monsters, seed, allies, options]: Parameters<typeof calculateMonsterCombat>
): FightProcessResult {
	return calculateMonsterCombat(team, user, place, monsters, seed, allies, {
		...options,
		canUseCapture: gameConfig.world.activeFeatures.includes('monisl') && options?.canUseCapture !== false
	});
}

/**
 * @summary Calculates a fight between two teams
 * If a seed is provided, the fight will be played using said seed. If not a seed will be generated.
 * Rules are:
 * - capture is not authorized
 * - stats are enabled
 *
 * The monsters are considered the defending team and in case of draw, the monsters (defenders) are considered as winners.
 *
 * @returns FightProcessResult
 **/
export function calculateFightBetweenPlayers(
	rules: FightRules,
	teamA: DinozToGetFighter[],
	cookerA: boolean,
	teamB: DinozToGetFighter[],
	cookerB: boolean,
	place: PlaceEnum,
	timeout?: number,
	seed?: string
): FightProcessResult {
	const rng_seed = seed ?? generateString(20);
	const rng = createXorShift32(hashStringToInt(rng_seed));

	const usedIds = new Set<number>();
	const preparedTeamA = teamA.map(dinoz => {
		let id = dinoz.id;
		if (usedIds.has(id)) {
			let candidateId = id + 10_000_000;
			while (usedIds.has(candidateId)) {
				candidateId++;
			}
			id = candidateId;
		}
		usedIds.add(id);
		return { ...dinoz, id };
	});

	const preparedTeamB = teamB.map(dinoz => {
		let id = dinoz.id;
		if (usedIds.has(id)) {
			let candidateId = id + 10_000_000;
			while (usedIds.has(candidateId)) {
				candidateId++;
			}
			id = candidateId;
		}
		usedIds.add(id);
		return { ...dinoz, id };
	});

	const fighters = getFighters(
		{
			dinozList: preparedTeamA,
			monsterList: []
		},
		{
			dinozList: preparedTeamB,
			monsterList: []
		},
		place,
		rng,
		false
	);

	const initialDinozList = [...preparedTeamA, ...preparedTeamB];

	// The gains of rank eggs are given in generateFight, for every kind of fight.

	const fightConfiguration: FightConfiguration = {
		seed: rng_seed,

		// Timeout
		timeout: timeout ?? 1000,

		// PvP may never use capture, irrespective of the caller's other options.
		rules: { ...rules, canUseCapture: false },

		// Teams
		attackerHasCook: cookerA,
		defenderHasCook: cookerB,

		// Fighters
		initialDinozList,
		fighters,

		// Place
		place
	};

	return generateFight(fightConfiguration, place, rng);
}

export type DinozToRewardFight = Pick<Dinoz, 'id' | 'name' | 'level' | 'experience' | 'life' | 'placeId'> & {
	status: Pick<DinozStatus, 'statusId'>[];
	skills: Pick<DinozSkills, 'skillId'>[];
	items: Pick<DinozItems, 'itemId'>[];
};

type InternalFightRewardOptions = FightRewardOptions & { privateFightSeed?: true };

type DungeonFightRewardOptions = InternalFightRewardOptions & {
	disableGoldReward: true;
	disableMonsterHuntReward: true;
};

type FightRewardInputs = [
	team: DinozToRewardFight[],
	monsters: MonsterFiche[],
	fightResult: FightProcessResult,
	place: PlaceEnum,
	user: Pick<User, 'id' | 'teacher'> & { clanId?: number | null; items: { itemId: number; quantity: number }[] }
];

/** The caller owns the transaction and supplies combat inputs read under that transaction. */
export async function rewardFightVsMonstersTx(
	tx: Prisma.TransactionClient,
	...[team, monsters, fightResult, place, user, options]: [...FightRewardInputs, options: DungeonFightRewardOptions]
) {
	if (!tx || tx === prisma) throw new Error('Dungeon fight rewards require a transaction client');
	if (options?.disableGoldReward !== true || options.disableMonsterHuntReward !== true) {
		throw new Error('Dungeon fight rewards require gold and monster hunt rewards to be disabled');
	}
	return settleFightRewards(tx, team, monsters, fightResult, place, user, options);
}

export async function rewardFightVsMonsters(...args: [...FightRewardInputs, options?: FightRewardOptions]) {
	return settleFightRewards(null, ...args);
}

/** Special combat retains ordinary reward rules inside its caller's account transaction. */
export function rewardSpecialFightVsMonstersTx(
	tx: Prisma.TransactionClient,
	...args: [...FightRewardInputs, options?: FightRewardOptions]
) {
	return settleFightRewards(tx, ...args);
}

async function settleFightRewards(
	tx: Prisma.TransactionClient | null,
	...[team, monsters, fightResult, place, user, options = {}]: [
		...FightRewardInputs,
		options?: InternalFightRewardOptions
	]
) {
	if (!team.length) {
		throw new ExpectedError('userNotFound');
	}

	for (const dinoz of team) {
		const attacker = fightResult.attackers.find(a => a.dinozId === dinoz.id);
		if (!attacker || !Number.isSafeInteger(attacker.hpLost) || attacker.hpLost < 0 || attacker.hpLost > dinoz.life) {
			const fighter = fightResult.fighters.find(f => f.id === dinoz.id && f.attacker);
			throw new Error(
				`Invalid fight HP loss: ${JSON.stringify({
					...(options.privateFightSeed ? {} : { seed: fightResult.seed }),
					dinozId: dinoz.id,
					hpLost: String(attacker?.hpLost),
					life: dinoz.life,
					startingHp: fighter?.startingHp,
					outcome: fightResult.outcome
				})}`
			);
		}
	}

	const participants = new Set(team.map(dinoz => dinoz.id));
	const processedCaptureIds = new Set<number>();
	for (const caught of fightResult.catches) {
		if (!participants.has(caught.dinozId) || !Number.isSafeInteger(caught.hp))
			throw new Error('Invalid capture participant or HP');
		if (caught.id === undefined) {
			if (!isAuthorizedCaptureSpecies(caught.monsterId)) throw new Error('Unregistered capture species');
		} else {
			if (!Number.isSafeInteger(caught.id) || caught.id <= 0 || processedCaptureIds.has(caught.id))
				throw new Error('Invalid capture identity');
			processedCaptureIds.add(caught.id);
		}
	}

	// Only an attacker victory grants victory rewards.
	const victory = fightResult.outcome === FightOutcome.AttackerWin;

	const userId = user.id;
	const db = tx ?? undefined;
	const inventory =
		tx && options.autoReequip
			? await tx.userItems.findMany({ where: { userId }, select: { itemId: true, quantity: true } })
			: user.items;
	const writeLog = async (input: CreateGameLogInput) => {
		if (tx) await createGameLog(input, tx);
		else void safeCreateGameLog(input);
	};

	const monsterHuntResult =
		victory && !options.disableMonsterHuntReward
			? await rewardMonsterHuntFight(userId, monsters, undefined, undefined, db)
			: {
					loot: [],
					rewards: []
				};

	const XP_NEWB_BONUS = [15, 10, 6.6, 4.3, 2.5];

	// let teamLevel = 0;
	// teamLevel += dinozData.level;

	const goldFactor = 1.0;
	let totalWinXP = 0;

	const teamLevel = team.reduce((acc, dinoz) => acc + dinoz.level, 0);

	let fgold = 0;
	let groupLevelUp = false;
	let gold = 0;

	for (const d of team) {
		//TODO escape
		/*//if escaped, no XP !
		if( Lambda.has( escaped, r.f) )
			continue;*/

		let xp = 0;
		const cur = d.level / teamLevel;

		/** Restrict the use of low level dinoz in order to make easy money **/
		let gfact = 1.0;
		if (d.experience >= getMaxXp(d) && d.level <= 5) gfact = 0.1;
		/** Dinoz with malediction not generating gold **/
		//if (d.status.some(status => status.statusId === DinozStatusId.CURSED)) {
		//	gfact = 0.0;
		//}

		for (const f of monsters) {
			const factor = f.level >= d.level ? 1 : 4 / (4 + (d.level - f.level));
			let monsterXp = (f.xp ?? 10) * factor * cur;
			fgold += (f.gold ?? 1.0) * factor * cur * gfact;
			// newbie bonus
			if (d.level <= 5) monsterXp += XP_NEWB_BONUS[d.level - 1] * cur;
			// bonus for fighters of same level of the monster
			if (Math.abs(f.level - d.level) <= 5 && f.xpBonus) monsterXp += f.xpBonus;
			xp += monsterXp;
		}

		xp = calculatePvExp(xp, d.level, gameConfig.dinoz.maxLevel, gameConfig.dinoz.initialMaxLevel);

		xp = calculateXPBonus(d, xp, user);
		xp = Math.max(0, Math.round(xp * getCombatZoneXpMultiplier(d.placeId) * (options.xpMultiplier ?? 1)));
		const max = getMaxXp(d);
		const reachedXpThreshold = d.experience + xp >= max;
		groupLevelUp ||= reachedXpThreshold;
		if (d.experience >= max) {
			// Only the first award that crosses the threshold can overflow.
			xp = 0;
		}
		totalWinXP += xp;

		const attacker = fightResult.attackers.find(a => a.dinozId === d.id);
		if (!attacker) {
			throw new ExpectedError(`Attacker ${d.id} doesn't exist.`);
		}

		await updateDinoz(
			d.id,
			{
				life: {
					decrement: attacker.hpLost
				},
				experience: {
					increment: victory ? xp : 0
				}
			},
			db
		);

		const xpEarned = victory ? xp : 0;

		if (xpEarned > 0) {
			await writeLog({
				type: GameLogType.XPEarned,
				userId,
				dinozId: d.id,
				dinozNameSnapshot: d.name,
				values: [String(xpEarned)],
				metadata: {
					source: 'fight',
					level: d.level,
					previousExperience: d.experience,
					newExperience: d.experience + xpEarned,
					levelup: reachedXpThreshold && d.level < gameConfig.dinoz.maxLevel
				}
			});
		}

		if (attacker.hpLost > 0) {
			await writeLog({
				type: GameLogType.HPLost,
				userId,
				dinozId: d.id,
				dinozNameSnapshot: d.name,
				values: [String(attacker.hpLost)],
				metadata: {
					source: 'fight',
					previousLife: d.life,
					newLife: Math.max(0, d.life - attacker.hpLost)
				}
			});
		}

		if (attacker.hpLost >= d.life) {
			await writeLog({
				type: GameLogType.Death,
				userId,
				dinozId: d.id,
				dinozNameSnapshot: d.name,
				metadata: {
					source: 'fight',
					placeId: d.placeId
				}
			});
		}

		// Log death if dinoz is dead
		if (attacker.hpLost >= d.life) {
			await incrementUserStat(StatTracking.DEATHS, userId, 1, db);
		}

		// Add statuses
		for (const status of attacker.statusGained) {
			if (d.status.some(s => s.statusId === status)) continue;

			await addStatusToDinoz(d.id, status, db);
		}

		// Handle dinoz statuses
		for (const dinozStatus of d.status) {
			if (dinozStatus.statusId === DinozStatusId.FIRE_CHARM || dinozStatus.statusId === DinozStatusId.WATER_CHARM) {
				// 1/11 chance to remove charm
				if (randomBetween(0, 10) === 0) {
					await removeStatusFromDinoz(d.id, dinozStatus.statusId, db);
				}
			}
		}

		gold += (getRandomNumber(0, 36) + 43) * 10; // Gold base average: 610
	}

	const napo = team.filter(d => d.items.some(i => i.itemId === Item.GOLDEN_NAPODINO)).length;
	const fprob = getRandomNumber(0, 100) - 10 * napo;

	let goldMultiplier = 1;
	if (fprob < 1) goldMultiplier = 10;
	else if (fprob < 11) goldMultiplier = 3;

	let teamSizeMalus = 1;
	for (let i = 2; i <= team.length; i++) {
		teamSizeMalus -= 0.5 * Math.pow(0.1, i - 2);
	}
	// Apply malus only if fgold is above or equal to 1.
	const malus = fgold >= 1 ? fgold * teamSizeMalus : fgold;
	gold = Math.round(gold * goldMultiplier * goldFactor * malus);

	const goldLost = fightResult.attackers.reduce((partialSum, a) => partialSum + a.goldLost, 0);
	gold -= goldLost;
	if (monsters.length === 0) {
		gold = 0;
	}

	// Check events monsters
	const eventMonsters = monsters.filter(m => m.events && m.events.length > 0);
	let itemWon = undefined;
	let itemWonQuantity = 0;
	const eventItemCounts = new Map<Item, number>();
	const activeRewardEvents = new Set(getActiveGameEvents().map(event => event.event));

	for (const monster of eventMonsters) {
		if (!victory || !monster.events?.length) {
			continue;
		}
		const activeMonsterEvents = monster.events.filter(event => activeRewardEvents.has(event));
		for (const event of activeMonsterEvents) {
			await incrementUserEventProgression(userId, event, 1, undefined, db);

			switch (event) {
				case GameEvent.CHRISTMAS:
					if (Math.random() < 0.1) {
						itemWon = Item.CHRISTMAS_TICKET;
						itemWonQuantity++;
						await addItemToInventory(userId, Item.CHRISTMAS_TICKET, 1, db);
					}
					break;
				case GameEvent.VALENTINE:
					if (monster.id !== Monster.FEBREZA) break;
					for (const reward of drawValentineRewards()) {
						const stock = await (db ?? prisma).userItems.findUnique({
							where: { itemId_userId: { userId, itemId: reward.itemId } }
						});
						if ((stock?.quantity ?? 0) + reward.quantity > itemList[reward.itemId].maxQuantity) continue;
						await addItemToInventory(userId, reward.itemId, reward.quantity, db);
						eventItemCounts.set(reward.itemId, (eventItemCounts.get(reward.itemId) ?? 0) + reward.quantity);
					}
					break;
				default:
					break;
			}
		}
	}

	// If attackers won
	if (!options.disableGoldReward) {
		if (victory) {
			await addMoney(userId, gold, db);
		} else if (goldLost) {
			await removeMoney(userId, goldLost, db);
		}
	}

	// Items used
	const merguezPerPlayer: Record<string, number> = {};
	const autoReequippedItems: Record<number, number> = {};
	const missingReequipItems: Record<number, number> = {};
	for (const fighter of [...fightResult.attackers, ...fightResult.defenders]) {
		for (const itemUsed of fighter.itemsUsed) {
			const itemRef = itemList[itemUsed];
			const isPermanentItem = itemUsed === Item.GOLDEN_NAPODINO || itemUsed === Item.BAMBOO_FRIEND;
			const isConsumableClassicItem = itemRef.itemType === ItemType.CLASSIC && !isPermanentItem;
			// Remove only consumable classic items.
			// Golden Napodino and Bamboo Friend are permanent equipped items.
			if (isConsumableClassicItem) {
				await removeItemFromDinoz(fighter.dinozId, itemUsed, db);
				if (options.autoReequip && fighter.userId === user.id) {
					const inventoryItem = inventory.find(i => i.itemId === itemUsed);
					if (inventoryItem && inventoryItem.quantity > 0) {
						inventoryItem.quantity--;
						await removeItem(user.id, itemUsed, 1, db);
						await addItemToDinoz(fighter.dinozId, itemUsed, db);
						autoReequippedItems[itemUsed] = (autoReequippedItems[itemUsed] || 0) + 1;
					} else {
						missingReequipItems[itemUsed] = (missingReequipItems[itemUsed] || 0) + 1;
					}
				}
			}
			if (itemUsed === Item.SCALE && fighter.dinozId) {
				await dischargeDinozScale(fighter.dinozId, db);
			}
			if (fighter.userId && itemUsed === Item.GOBLIN_MERGUEZ) {
				if (!merguezPerPlayer[fighter.userId]) {
					merguezPerPlayer[fighter.userId] = 0;
				}
				merguezPerPlayer[fighter.userId]++;
			}
			await writeLog({
				type: GameLogType.ItemUsed,
				userId: fighter.userId,
				dinozId: fighter.dinozId,
				values: [String(itemUsed)],
				metadata: {
					source: 'fight',
					itemId: itemUsed
				}
			});
		}
	}

	// Handle goblin merguez
	for (const [userId, merguezUsed] of Object.entries(merguezPerPlayer)) {
		await incrementUserStat(StatTracking.MERGUEZ, userId, merguezUsed, db);
		const advanceScenario = (client: Prisma.TransactionClient) =>
			advanceMerguezScenarioOnMerguezUsedTx(client, { userId, usedCount: merguezUsed });
		if (tx) await advanceScenario(tx);
		else await prisma.$transaction(advanceScenario);
	}

	// Catches
	for (const dinozCatch of fightResult.catches) {
		const owner = { userId, dinozId: dinozCatch.dinozId };
		if (dinozCatch.id === undefined) {
			// New catch
			// Ignore dead catch
			if (dinozCatch.hp <= 0) continue;
			// Create catch
			await createCatch(owner, dinozCatch.monsterId, dinozCatch.hp, db);
		} else {
			// Existing catch
			// Delete catch if dead
			if (dinozCatch.hp <= 0) {
				await removeCatch(owner, dinozCatch.id, db);
				continue;
			}
			// Update catch
			await updateCatch(owner, dinozCatch.id, dinozCatch.hp, db);
		}
	}

	const fighters = fightResult.fighters.map(f => {
		return {
			id: f.id,
			type: f.type,
			name: f.name,
			display: f.display,
			attacker: f.attacker,
			maxHp: f.maxHp,
			startingHp: f.startingHp,
			currentHp: f.startingHp,
			energy: f.energy,
			maxEnergy: f.maxEnergy,
			energyRecovery: f.energyRecovery,
			costume: f.costume,
			dark: f.dark,
			size: f.size,
			entrance: f.entrance
		};
	});
	return {
		fighters: fighters,
		goldEarned: options.disableGoldReward ? 0 : victory ? gold : -goldLost,
		xpEarned: victory ? totalWinXP : 0,
		levelUp: victory ? groupLevelUp : false,
		totalHpLost: fightResult.attackers.reduce((partialSum, a) => partialSum + a.hpLost, 0),
		result: victory,
		outcome: PUBLIC_FIGHT_OUTCOMES[fightResult.outcome],
		history: fightResult.steps,
		hpLost: fightResult.attackers.map(a => ({
			id: a.dinozId,
			hpLost: a.hpLost
		})),
		itemsUsed: fightResult.attackers.map(a => ({
			id: a.dinozId,
			itemsUsed: a.itemsUsed
		})),
		place: place,
		itemWon: itemWon,
		itemWonQuantity: itemWonQuantity,
		eventItems: eventItemCounts.size
			? Array.from(eventItemCounts, ([itemId, count]) => ({ itemId, count }))
			: undefined,
		monsterHuntLoot: monsterHuntResult.loot.length > 0 ? monsterHuntResult.loot : undefined,
		monsterHuntRewards: monsterHuntResult.rewards.length > 0 ? monsterHuntResult.rewards : undefined,
		autoReequipped: Object.entries(autoReequippedItems).map(([id, count]) => ({ itemId: Number(id), count })),
		missingReequip: Object.entries(missingReequipItems).map(([id, count]) => ({ itemId: Number(id), count }))
	};
}

/**
 * Calculate the probability of a monster to appear
 * @param dinozLevel Level of the dinoz
 * @param p Probability of the monster to appear
 * @param monsterLvl Level of the monster
 * @returns The probability of the monster to appear
 */
function monsterLevelProba(dinozLevel: number, p: number, monsterLvl: number): number {
	let delta = dinozLevel - monsterLvl;
	// If monster level is higher than dinoz level
	if (delta < 0) {
		// If monster is too high level p = 0
		if (delta < -3) return 0;
		delta = -delta * 3;
	}
	delta = Math.pow(delta, 1.5);
	return Math.round((p * 1000) / (3 + delta));
}

function eventMonsterProba(
	dinozLevel: number,
	p: number,
	monsterLvl: number,
	event: ActiveGameEvent,
	eventMonsterKilled: number
) {
	let eventFactor = 1;
	if (event.softCap !== undefined && eventMonsterKilled > event.softCap) {
		eventFactor = 0.3 * Math.exp(-0.039 * (eventMonsterKilled - event.softCap));
	}
	let delta = dinozLevel - monsterLvl;
	if (delta < 0) {
		if (delta < -3) {
			return 0;
		}
		delta = -delta * 3;
	}
	delta = Math.pow(delta, 1.5);
	const probability = Math.round((p * 1000) / (3 + delta));
	return Math.round(probability * eventFactor);
}

function monsterHuntMonsterProba(
	dinozLevel: number,
	spawnWeight: number,
	monsterLvl: number,
	hunt: ActiveMonsterHunt,
	dailyKills: number
): number {
	let huntFactor = 1;
	if (dailyKills > hunt.softCap) {
		huntFactor = 0.3 * Math.exp(-0.039 * (dailyKills - hunt.softCap));
	}
	let delta = dinozLevel - monsterLvl;
	if (delta < 0) {
		if (delta < -3) {
			return 0;
		}
		delta = -delta * 3;
	}
	delta = Math.pow(delta, 1.5);
	const probability = Math.round((spawnWeight * 1000) / (3 + delta));
	return Math.round(probability * huntFactor);
}

function getMonsterActiveEvent(monster: MonsterFiche, activeEvents: ActiveGameEvent[]): ActiveGameEvent | undefined {
	if (!monster.events?.length) {
		return undefined;
	}
	return activeEvents.find(activeEvent => monster.events?.includes(activeEvent.event));
}

/**
 * @summary Return a list of monsters to fight
 * @param team List of dinoz
 * @param placeOfFight Place of the fight
 * @returns List of monsters to fight
 */
export async function generateMonsterList(
	team: (Pick<Dinoz, 'id' | 'level' | 'placeId'> & {
		userId?: string | null;
		missions?: Pick<DinozMissions, 'id' | 'missionKey' | 'progression' | 'tracking' | 'isCompleted'>[];
	})[],
	placeOfFight: PlaceEnum,
	missionSourceDinozId?: number,
	dungeonMonsterKeys?: readonly string[],
	tx?: Prisma.TransactionClient
): Promise<MonsterFiche[]> {
	const dungeonRoster = dungeonMonsterKeys === undefined ? null : new Set(dungeonMonsterKeys);
	let teamPowerLevel = 0;
	let greatestFighterLevel = 0;
	for (const dinoz of team) {
		teamPowerLevel += dinoz.level;
		if (dinoz.level > greatestFighterLevel) {
			greatestFighterLevel = dinoz.level;
		}
	}
	const diff = (team.length + 2) / (team.length * 2 + 1);
	teamPowerLevel = Math.round(teamPowerLevel * diff);
	const specialProb = getRandomNumber(0, 100);
	const place = Object.values(placeListv2).find(entry => entry.placeId === placeOfFight);
	if (!place) {
		throw new ExpectedError(`This place doesn't exist.`);
	}
	// Game Events
	const activeEvents = getActiveGameEvents();
	let eventMonsterKilled = 0;
	if (activeEvents.length > 0 && team[0].userId) {
		const playerEvent = await getUserEventTracking(team[0].userId, activeEvents[0].event, undefined, tx);
		eventMonsterKilled = playerEvent?.daily ?? 0;
	}
	// Monster Hunt
	const activeMonsterHunt = await getActiveMonsterHunt(undefined, tx);
	let monsterHuntDailyKills = 0;
	if (activeMonsterHunt && team[0].userId) {
		monsterHuntDailyKills = await getMonsterHuntDailyKills(activeMonsterHunt.id, team[0].userId, undefined, tx);
	}

	// Donner la priorité au Dinoz actif, puis à ses suiveurs.
	const orderedMissionTeam =
		missionSourceDinozId == null
			? team
			: [
					...team.filter(dinoz => dinoz.id === missionSourceDinozId),
					...team.filter(dinoz => dinoz.id !== missionSourceDinozId)
				];

	let missionKillGoal: MissionKillGoal | null = null;
	for (const member of orderedMissionTeam) {
		if (!member.missions?.length) {
			continue;
		}

		const mission = resolveCurrentMission(member.missions, placeOfFight);

		if (!mission || mission.currentGoal?.type !== 'KILL') {
			continue;
		}

		const goal = mission.currentGoal;
		if (goal?.type !== 'KILL') {
			continue;
		}
		if (goal.kill.place != null && goal.kill.place !== placeOfFight) {
			continue;
		}
		if (goal.kill.zone != null && goal.kill.zone !== place.map) {
			continue;
		}
		if (mission.state.tracking >= goal.kill.count) {
			continue;
		}
		missionKillGoal = goal;
		break;
	}
	const missionKillMonsterKeys = new Set(missionKillGoal?.kill.monsterKeys ?? []);
	const missionKillForce = Boolean(missionKillGoal?.kill.force);
	// A forced mission may override a monster's natural spawn zone
	// only when the mission explicitly defines a location.
	const missionKillAllowsOutsideZone =
		missionKillForce && (missionKillGoal?.kill.place != null || missionKillGoal?.kill.zone != null);
	const MISSION_MONSTER_ODDS_MULTIPLIER = 1.5;
	function isLeaderMissionMonster(monster: MonsterFiche): boolean {
		const monsterKey = getMonsterKeyById(monster.id);
		return monsterKey !== null && missionKillMonsterKeys.has(monsterKey);
	}
	const activeEventNames = new Set(activeEvents.map(event => event.event));
	const availableMonsters = Object.values(monsterList).filter(monster => {
		// MT dungeons have their own canonical XML monster roster.
		if (dungeonRoster !== null) {
			return dungeonRoster.has(getMonsterKeyById(monster.id) ?? '');
		}
		// Febrez is inserted once per encounter using the original 30% event chance.
		if (monster.id === Monster.FEBREZA) {
			return false;
		}
		if (monster.places && !monster.places.includes(place.placeId)) {
			return false;
		}
		if (monster.events && monster.events.length > 0 && !monster.events.some(event => activeEventNames.has(event))) {
			return false;
		}
		// Natural monster spawn zone.
		if (monster.zones.includes(place.map)) {
			return true;
		}
		// Only geographically restricted missions may override
		// the natural spawn zone of their targeted monsters.
		return missionKillAllowsOutsideZone && isLeaderMissionMonster(monster);
	});
	const availableMonsterHuntMonsters =
		dungeonRoster !== null
			? []
			: (activeMonsterHunt?.monsters.filter(entry => {
					if (entry.globalSpawn) {
						return true;
					}
					const monster = entry.monster;
					if (monster.places?.length && !monster.places.includes(place.placeId)) {
						return false;
					}
					return monster.zones.includes(place.map);
				}) ?? []);
	const forcedMissionMonsterPool = availableMonsters.filter(monster => isLeaderMissionMonster(monster));
	const monsters = availableMonsters.map(monster => {
		if (dungeonRoster === null && isLeaderMissionMonster(monster)) {
			return {
				monster,
				p: monsterLevelProba(greatestFighterLevel, monster.odds * MISSION_MONSTER_ODDS_MULTIPLIER, monster.level)
			};
		}
		if (monster.special) {
			const display = monster.odds >= specialProb;
			return {
				monster,
				p: monsterLevelProba(greatestFighterLevel, display ? 100 : 0, monster.level)
			};
		}
		const monsterEvent = getMonsterActiveEvent(monster, activeEvents);
		if (monsterEvent) {
			return {
				monster,
				p: eventMonsterProba(greatestFighterLevel, monster.odds, monster.level, monsterEvent, eventMonsterKilled)
			};
		}
		return {
			monster,
			p: monsterLevelProba(greatestFighterLevel, monster.odds, monster.level)
		};
	});
	const monsterHuntMonsters =
		activeMonsterHunt === null
			? []
			: availableMonsterHuntMonsters.map(entry => ({
					monster: entry.monster,
					p: monsterHuntMonsterProba(
						greatestFighterLevel,
						entry.spawnWeight,
						entry.monster.level,
						activeMonsterHunt,
						monsterHuntDailyKills
					)
				}));
	const encounterMonsters = [...monsters, ...monsterHuntMonsters];
	let monsterLevel = 0;
	const monsterArray: MonsterFiche[] = [];
	let total = 0;
	for (const monsterEntry of encounterMonsters) {
		if (monsterEntry.p === null) {
			monsterLevel += monsterEntry.monster.level;
			monsterArray.push(monsterEntry.monster);
		} else {
			total += monsterEntry.p;
		}
	}
	if (monsterArray.length === 0 && total === 0) {
		for (const monsterEntry of encounterMonsters) {
			monsterEntry.p = 100;
		}
	}
	const mdelta = Math.max(Math.round(teamPowerLevel / 4), 2);
	const ml = encounterMonsters
		.filter(entry => entry.p > 0)
		.map(entry => ({
			monster: entry.monster,
			odds: entry.p
		}));
	if (
		dungeonRoster === null &&
		missionKillForce &&
		forcedMissionMonsterPool.length > 0 &&
		!monsterArray.some(monster => isLeaderMissionMonster(monster))
	) {
		const forcedMonster = weightedRandom(
			forcedMissionMonsterPool.map(monster => ({
				monster,
				odds: Math.max(monster.odds, 1)
			}))
		).monster;
		monsterArray.push(forcedMonster);
		monsterLevel += forcedMonster.level;
	}
	if (ml.length === 0) {
		return monsterArray;
	}
	const initialCount = monsterArray.length;
	const initialBudget = teamPowerLevel - monsterLevel;
	while (monsterLevel < teamPowerLevel) {
		if (dungeonRoster !== null && monsterArray.length >= 24) break;
		const selectedMonster = weightedRandom(ml).monster;
		let count = 1;
		if (selectedMonster.groups) {
			const weightedGroup = weightedRandom(selectedMonster.groups).quantity;
			count += weightedGroup;
		}
		for (let i = 0; i < count; i++) {
			if (dungeonRoster !== null && monsterArray.length >= 24) break;
			monsterLevel += selectedMonster.level;
			monsterArray.push(selectedMonster);
			if (selectedMonster.groups && count > 1 && monsterLevel >= teamPowerLevel) {
				break;
			}
		}
		if (selectedMonster.special) {
			break;
		}
		monsterLevel += mdelta;
	}
	if (dungeonRoster === null && activeEventNames.has(GameEvent.CHRISTMAS)) {
		const initial = monsterArray.slice(0, initialCount);
		if (!initial.some(monster => monster.events?.includes(GameEvent.CHRISTMAS))) {
			const original = monsterArray.slice(initialCount);
			const boosted = boostChristmasEncounter(ml, initialBudget, mdelta, original, () => original);
			if (boosted !== original) monsterArray.splice(initialCount, monsterArray.length - initialCount, ...boosted);
		}
	}
	// Valentine: one Febrez in 30% of regular encounters, only in the nine MT zones.
	const valentineZones = [
		MapZone.DINOLAND,
		MapZone.DINOWEST,
		MapZone.JUNGLE,
		MapZone.ILES,
		MapZone.GTOUTCHAUD,
		MapZone.STEPPE,
		MapZone.NIMBAO,
		MapZone.ILEMONSTRE,
		MapZone.CAUSHEMESH
	];
	if (
		dungeonRoster === null &&
		activeEventNames.has(GameEvent.VALENTINE) &&
		valentineZones.includes(place.map) &&
		Math.random() < 0.3
	) {
		monsterArray.push(monsterList[Monster.FEBREZA]);
	}
	return monsterArray;
}

function orderFightTeamByActiveDinoz<T extends { id: number }>(team: T[], activeDinozId: number): T[] {
	const activeDinoz = team.find(dinoz => dinoz.id === activeDinozId);
	if (!activeDinoz) {
		return team;
	}
	return [activeDinoz, ...team.filter(dinoz => dinoz.id !== activeDinozId)];
}
