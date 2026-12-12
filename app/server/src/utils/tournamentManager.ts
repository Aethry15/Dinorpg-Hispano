/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/staging/ed-be/src/utils/tournamentManager.ts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors from 2026-08-31 through 2026-09-20.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Language } from '@dinorpg/core/models/config/language.js';
import {
	DOJO_MAX_SERIES,
	POOL_COUNT,
	POOL_LOSS_COUNT,
	POOL_SIZE,
	POOL_WIN_COUNT
} from '@dinorpg/core/models/dojo/constants.js';
import { COMMON_TOURNAMENT_RACES, RARE_TOURNAMENT_RACES } from '@dinorpg/core/models/dojo/teamFormat.js';
import {
	type MetaData,
	type RawTournamentMatch,
	TournamentPhase,
	type TournamentState
} from '@dinorpg/core/models/dojo/tournament.js';
import { ItemType } from '@dinorpg/core/models/enums/ItemType.js';
import { RewardEnum } from '@dinorpg/core/models/enums/Parser.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { RaceEnum } from '@dinorpg/core/models/enums/Race.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { NewsType } from '@dinorpg/core/models/news/news.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { DinozState, type Prisma } from '../../../prisma/index.js';
import gameConfig from '../config/game.config.js';
import {
	completeDojoSettlement,
	freezeDojoSettlement,
	lockDojoEdition,
	MIN_DOJO_TEAMS,
	transferDojoReserve
} from '../Dojo/Service/dojoBalance.service.js';
import { getDinozForDojoFight } from '../Dojo/Service/dojoTest.service.js';
import { deliverDojoItem } from '../Dojo/Service/pendingDojoPrize.service.js';
import { calculateFightBetweenPlayers } from '../Fight/Service/fight.service.js';
import { dischargeDinozScale } from '../Inventory/Controller/dischargeDinozScale.controller.js';
import { removeItemFromDinoz } from '../Inventory/Controller/removeItemFromDinoz.controller.js';
import { newsService } from '../News/Service/news.service.js';
import { publishOfficialEventNews } from '../News/Service/officialEventNews.service.js';
import { newNotif } from '../Notification/Service/notification.service.js';
import { prisma } from '../prisma.js';
import { addMoney, addTreasureTicketTx } from '../User/Controller/money.controller.js';
import type { FightRules } from '../utils/fight/fight.mapper.js';
import { grantTournamentPrize } from './tournamentRewards.js';

export function generateTournamentFormat(teamSize = Math.floor(Math.random() * 5) + 2): {
	teamSize: number;
	raceMinimum: number;
	teamRace: RaceEnum[];
} {
	const raceMinimum = teamSize;

	const minRaces = 1.5 * teamSize;
	const maxRaces = 4 * teamSize;
	const totalAllowedRacesCount = Math.floor(Math.random() * (maxRaces - minRaces + 1)) + minRaces;

	// races are selected randomly from the common pool first, then from the remaining common and rare pool
	const shuffledCommon = [...COMMON_TOURNAMENT_RACES].sort(() => Math.random() - 0.5);
	const selectedCommon = shuffledCommon.slice(0, teamSize);

	const remainingCommon = shuffledCommon.slice(teamSize);
	const remainingPool = [...remainingCommon, ...RARE_TOURNAMENT_RACES].sort(() => Math.random() - 0.5);

	const remainingCountToSelect = totalAllowedRacesCount - teamSize;
	const selectedRemaining = remainingPool.slice(0, remainingCountToSelect);

	const selectedRaces = [...selectedCommon, ...selectedRemaining].sort((a, b) => a - b);

	return {
		teamSize,
		raceMinimum,
		teamRace: selectedRaces
	};
}

// ---------------------------------------------------------------------------
// Job keys
// ---------------------------------------------------------------------------
//

//
//   Mon 00:00  TOURNAMENT_INIT_JOB_KEY      — create tournament, open qualifications
//   Mon 00:00  TOURNAMENT_POOLS_START_JOB_KEY — (1 week later) close qualifications, assign pools, play round 0
//   Mon 12:00  TOURNAMENT_POOLS_R1_JOB_KEY  — round 1 pool
//   Tue 12:00  TOURNAMENT_POOLS_R2_JOB_KEY  — round 2 pool
//   Wed 12:00  TOURNAMENT_FINALS_R0_JOB_KEY — 1/16 (32→16)
//   Thu 12:00  TOURNAMENT_FINALS_R1_JOB_KEY — 1/8 (16→8)
//   Fri 12:00  TOURNAMENT_FINALS_R2_JOB_KEY — 1/4 (8→4)
//   Sat 12:00  TOURNAMENT_FINALS_R3_JOB_KEY — 1/2 (4→2)
//   Sun 12:00  TOURNAMENT_FINALS_R4_JOB_KEY — final (2→1)
//

export const TOURNAMENT_INIT_JOB_KEY = 'tournament-init'; // mon 00:00
export const TOURNAMENT_POOLS_START_JOB_KEY = 'tournament-pools-start'; // mon 00:00 (next week)
export const TOURNAMENT_POOLS_R1_JOB_KEY = 'tournament-pools-round-1'; // mon 12:00
export const TOURNAMENT_POOLS_R2_JOB_KEY = 'tournament-pools-round-2'; // tue 12:00
export const TOURNAMENT_FINALS_R0_JOB_KEY = 'tournament-finals-r0'; // wed 12:00
export const TOURNAMENT_FINALS_R1_JOB_KEY = 'tournament-finals-r1'; // thu 12:00
export const TOURNAMENT_FINALS_R2_JOB_KEY = 'tournament-finals-r2'; // fri 12:00
export const TOURNAMENT_FINALS_R3_JOB_KEY = 'tournament-finals-r3'; // sat 12:00
export const TOURNAMENT_FINALS_R4_JOB_KEY = 'tournament-finals-r4'; // sun 12:00

// ---------------------------------------------------------------------------
// Fixed 5-match GSL bracket per pool of 4 (2 wins → qualify, 2 losses → out)
//
//   Round 0:  M1: seedA vs seedB     M2: seedC vs seedD
//   Round 1:  M3: W(M1) vs W(M2)    — winner qualifies 2-0
//             M4: L(M1) vs L(M2)    — loser eliminated 0-2
//   Round 2:  M5: L(M3) vs W(M4)   — winner qualifies 2-1, loser eliminated 1-2
// ---------------------------------------------------------------------------
interface MatchDep {
	matchNumber: number;
	result: 'winner' | 'loser';
}
interface PoolMatchPlan {
	matchNumber: number;
	round: number;
	leftFrom: MatchDep | null;
	rightFrom: MatchDep | null;
}

const POOL_MATCH_PLAN: PoolMatchPlan[] = [
	{ matchNumber: 1, round: 0, leftFrom: null, rightFrom: null },
	{ matchNumber: 2, round: 0, leftFrom: null, rightFrom: null },
	{
		matchNumber: 3,
		round: 1,
		leftFrom: { matchNumber: 1, result: 'winner' },
		rightFrom: { matchNumber: 2, result: 'winner' }
	},
	{
		matchNumber: 4,
		round: 1,
		leftFrom: { matchNumber: 1, result: 'loser' },
		rightFrom: { matchNumber: 2, result: 'loser' }
	},
	{
		matchNumber: 5,
		round: 2,
		leftFrom: { matchNumber: 3, result: 'loser' },
		rightFrom: { matchNumber: 4, result: 'winner' }
	}
];

const TOURNAMENT_RULES: FightRules = {
	canUseCapture: false,
	castleFight: false,
	enableStats: false,
	poisonEnabled: false,
	canUseEquipment: true,
	canUsePermanentEquipmentOnly: false
};

const FINALS_STEP_OFFSET = 10;
// round 0 (1/16) → tournamentStep 10, round 1 (1/8) → 11, …, round 4 (finale) → 14

export function getNextMondayMidnightUtc(date: Date): Date {
	const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0));
	const day = date.getUTCDay();
	if (day === 1 && date.getTime() <= result.getTime()) {
		return result;
	}
	const daysUntilMonday = (8 - day) % 7 || 7;
	result.setUTCDate(result.getUTCDate() + daysUntilMonday);
	return result;
}

// ---------------------------------------------------------------------------

export class TournamentManager {
	static canCreateEdition(): boolean {
		return gameConfig.world.allowNewInterdojoEditions;
	}

	static calculateNextScheduledMatch(
		tournamentDate: Date,
		lastFightStep: number | null,
		currentDate = new Date()
	): Date {
		const qualificationStart = new Date(tournamentDate);
		const qualificationEnd = new Date(tournamentDate);
		qualificationEnd.setDate(qualificationEnd.getDate() + 14); // Durée des qualifications : 2 semaines
		const poolsStart = new Date(qualificationEnd);

		const poolsR1Date = new Date(poolsStart.getTime() + 12 * 3600 * 1000); // Mon 12:00
		const poolsR2Date = new Date(poolsStart.getTime() + 36 * 3600 * 1000); // Tue 12:00
		const finalsR0Date = new Date(poolsStart.getTime() + 60 * 3600 * 1000); // Wed 12:00
		const finalsR1Date = new Date(poolsStart.getTime() + 84 * 3600 * 1000); // Thu 12:00
		const finalsR2Date = new Date(poolsStart.getTime() + 108 * 3600 * 1000); // Fri 12:00
		const finalsR3Date = new Date(poolsStart.getTime() + 132 * 3600 * 1000); // Sat 12:00
		const finalsR4Date = new Date(poolsStart.getTime() + 156 * 3600 * 1000); // Sun 12:00
		const tournamentEndDate = new Date(poolsStart.getTime() + 168 * 3600 * 1000); // Mon 00:00 après finale

		if (lastFightStep !== null && lastFightStep !== undefined) {
			if (lastFightStep >= FINALS_STEP_OFFSET + 4) return tournamentEndDate; // Finale played
			if (lastFightStep >= FINALS_STEP_OFFSET + 3) return finalsR4Date; // 1/2 played -> Finale
			if (lastFightStep >= FINALS_STEP_OFFSET + 2) return finalsR3Date; // 1/4 played -> 1/2
			if (lastFightStep >= FINALS_STEP_OFFSET + 1) return finalsR2Date; // 1/8 played -> 1/4
			if (lastFightStep >= FINALS_STEP_OFFSET) return finalsR1Date; // 1/16 played -> 1/8
			if (lastFightStep >= 2) return finalsR0Date; // Pools R2 played -> 1/16
			if (lastFightStep >= 1) return poolsR2Date; // Pools R1 played -> Pools R2
			if (lastFightStep >= 0) return poolsR1Date; // Pools R0 played -> Pools R1
		}

		if (currentDate < qualificationEnd) {
			return qualificationEnd;
		}

		const milestones = [
			qualificationEnd,
			poolsR1Date,
			poolsR2Date,
			finalsR0Date,
			finalsR1Date,
			finalsR2Date,
			finalsR3Date,
			finalsR4Date,
			tournamentEndDate
		];

		const upcoming = milestones.find(date => date > currentDate);
		return upcoming ?? tournamentEndDate;
	}

	static async getCurrentTournamentState(
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	): Promise<TournamentState | null> {
		return TournamentManager.getCurrentTournament(prismaClient);
	}

	static async getCurrentTournament(
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	): Promise<TournamentState | null> {
		const currentDate = new Date();
		const tournament = await prismaClient.tournament.findFirst({ orderBy: { date: 'desc' } });
		if (!tournament) return null;
		const [settlement] = await prismaClient.$queryRaw<{ cancelled: boolean }[]>`
			SELECT "cancelled" FROM "DojoSettlement" WHERE "tournamentId" = ${tournament.id}::uuid`;

		const qualificationStart = new Date(tournament.date);
		const qualificationEnd = new Date(tournament.date);
		qualificationEnd.setUTCDate(qualificationEnd.getUTCDate() + 14);
		const poolsStart = new Date(qualificationEnd);
		const finalsStart = new Date(poolsStart);
		finalsStart.setUTCDate(finalsStart.getUTCDate() + 2);
		const finalsEnd = new Date(finalsStart);
		finalsEnd.setUTCDate(finalsEnd.getUTCDate() + 5);

		const PHASE_TOLERANCE_MS = 60_000;

		let phase: TournamentPhase = TournamentPhase.STARTING;
		if (currentDate >= qualificationStart && currentDate < qualificationEnd) phase = TournamentPhase.QUALIFICATION;
		else if (currentDate >= new Date(qualificationEnd.getTime() - PHASE_TOLERANCE_MS) && currentDate < finalsStart)
			phase = TournamentPhase.POOLS;
		else if (currentDate >= finalsStart && currentDate < finalsEnd) phase = TournamentPhase.FINALS;
		else if (currentDate >= finalsEnd) phase = TournamentPhase.ENDED;

		if (settlement?.cancelled) phase = TournamentPhase.ENDED;
		if (phase !== TournamentPhase.ENDED) {
			const hasFinalBracket =
				(await prismaClient.tournamentTeam.count({
					where: { tournamentId: tournament.id, finalSeed: { not: null } }
				})) > 0;

			if (hasFinalBracket) {
				phase = TournamentPhase.FINALS;
			} else if (phase !== TournamentPhase.FINALS) {
				const hasPools =
					(await prismaClient.tournamentTeam.count({
						where: { tournamentId: tournament.id, poolNumber: { not: null } }
					})) > 0;
				if (hasPools) phase = TournamentPhase.POOLS;
			}
		}

		const lastFight = await prismaClient.fightArchive.findFirst({
			where: { tournamentId: tournament.id },
			orderBy: { tournamentStep: 'desc' }
		});

		const nextScheduledMatch = TournamentManager.calculateNextScheduledMatch(
			tournament.date,
			lastFight ? lastFight.tournamentStep : null,
			currentDate
		);

		return {
			id: tournament.id,
			phase,
			round: lastFight ? lastFight.tournamentStep + 1 : 0,
			nextScheduledMatch,
			schedule: { qualificationStart, qualificationEnd, poolsStart, finalsStart },
			cashPrice: tournament.cashPrice,
			levelLimit: tournament.levelLimit,
			itemsAllowed: tournament.itemsAllowed
		};
	}

	// -------------------------------------------------------------------------
	// Job handlers
	// -------------------------------------------------------------------------

	static async scheduleTournamentStepJobs(
		tournamentId: string,
		qualificationStart: Date,
		prismaClient = prisma
	): Promise<void> {
		const qualificationEnd = new Date(qualificationStart.getTime() + 14 * 24 * 3600 * 1000);
		const poolsStart = qualificationEnd;
		const poolsR1Date = new Date(poolsStart.getTime() + 12 * 3600 * 1000);
		const poolsR2Date = new Date(poolsStart.getTime() + 36 * 3600 * 1000);
		const finalsR0Date = new Date(poolsStart.getTime() + 60 * 3600 * 1000);
		const finalsR1Date = new Date(poolsStart.getTime() + 84 * 3600 * 1000);
		const finalsR2Date = new Date(poolsStart.getTime() + 108 * 3600 * 1000);
		const finalsR3Date = new Date(poolsStart.getTime() + 132 * 3600 * 1000);
		const finalsR4Date = new Date(poolsStart.getTime() + 156 * 3600 * 1000);

		const stepJobs = [
			{ key: TOURNAMENT_POOLS_START_JOB_KEY, name: 'Tournament — pools start + round 0', nextRunAt: poolsStart },
			{ key: TOURNAMENT_POOLS_R1_JOB_KEY, name: 'Tournament — pool round 1', nextRunAt: poolsR1Date },
			{ key: TOURNAMENT_POOLS_R2_JOB_KEY, name: 'Tournament — pool round 2 + bracket', nextRunAt: poolsR2Date },
			{ key: TOURNAMENT_FINALS_R0_JOB_KEY, name: 'Tournament — finals 1/16', nextRunAt: finalsR0Date },
			{ key: TOURNAMENT_FINALS_R1_JOB_KEY, name: 'Tournament — finals 1/8', nextRunAt: finalsR1Date },
			{ key: TOURNAMENT_FINALS_R2_JOB_KEY, name: 'Tournament — finals QF', nextRunAt: finalsR2Date },
			{ key: TOURNAMENT_FINALS_R3_JOB_KEY, name: 'Tournament — finals SF', nextRunAt: finalsR3Date },
			{ key: TOURNAMENT_FINALS_R4_JOB_KEY, name: 'Tournament — finals Final', nextRunAt: finalsR4Date }
		];

		for (const step of stepJobs) {
			await prismaClient.jobDefinition.upsert({
				where: { key: step.key },
				update: {
					enabled: true,
					nextRunAt: step.nextRunAt,
					status: 'IDLE',
					lastError: null,
					lockedAt: null,
					lockedBy: null
				},
				create: {
					key: step.key,
					name: step.name,
					type: 'DAILY_AT',
					timezone: 'UTC',
					enabled: true,
					nextRunAt: step.nextRunAt,
					lockTimeoutS: 300
				}
			});
		}
	}

	/**
	 * Initialise un tournoi :
	 * - Publie la news avec les règles du tournoi à la date indiquée par l'admin.
	 * - Les qualifications débutent dans la nuit du dimanche au lundi qui suit et durent 2 semaines.
	 * - Active et programme les 8 jobs d'étapes (poules et finales).
	 */
	static async initTournamentJob(
		prismaClient = prisma,
		force = false,
		customOptions?: {
			startDate?: Date | string;
			teamSize?: number;
			levelLimit?: number;
			poison?: boolean;
			itemsAllowed?: boolean;
			cashPrice?: number;
		}
	): Promise<void> {
		if (!TournamentManager.canCreateEdition()) {
			throw new ExpectedError('interdojoNewEditionsPaused', { statusCode: 409 });
		}
		const existing = await TournamentManager.getCurrentTournament(prismaClient);
		if (existing && existing.phase !== TournamentPhase.ENDED) return;

		const announcementDate = customOptions?.startDate ? new Date(customOptions.startDate) : new Date();
		const qualificationStart = getNextMondayMidnightUtc(announcementDate);
		const qualificationEnd = new Date(qualificationStart.getTime() + 14 * 24 * 3600 * 1000);

		const generated = generateTournamentFormat(customOptions?.teamSize);
		const teamSize = generated.teamSize;
		const raceMinimum = generated.raceMinimum;
		const teamRace = generated.teamRace;

		const itemsAllowed = customOptions?.itemsAllowed ?? Math.random() < 0.5;
		const poison = customOptions?.poison ?? Math.random() < 0.5;
		const levelLimit = customOptions?.levelLimit ?? 50;
		const cashPrice = customOptions?.cashPrice ?? 0;
		if (cashPrice !== 0) throw new ExpectedError('dojoUnfundedPrizePool', { statusCode: 409 });
		const tournament = await prismaClient.$transaction(async tx => {
			await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('dojo:new-edition', 0))`;
			const current = await TournamentManager.getCurrentTournament(tx);
			if (current && current.phase !== TournamentPhase.ENDED) {
				throw new ExpectedError('dojoEditionAlreadyOpen', { statusCode: 409 });
			}
			const edition = await tx.tournament.create({
				data: {
					date: qualificationStart,
					formatName: 'custom',
					levelLimit,
					raceMinimum,
					teamRace: teamRace.join(','),
					teamSize,
					cashPrice,
					poison,
					itemsAllowed,
					nextRound: qualificationEnd
				}
			});
			await transferDojoReserve(tx, edition.id);
			return edition;
		});

		// Reset dojo qualification rankings and challenge history for the new tournament
		await prismaClient.dojo.updateMany({
			data: {
				reputation: 0,
				dailyReset: DOJO_MAX_SERIES,
				tournamentTeamId: null
			}
		});
		await prismaClient.ranking.updateMany({
			data: {
				dojo: 0
			}
		});
		await prismaClient.dojoChallengeHistory.deleteMany({});
		await prismaClient.dojoOpponents.deleteMany({});
		await prismaClient.dojoTeam.deleteMany({});

		const publication = await publishOfficialEventNews(
			'dojo-start',
			tournament.id,
			announcementDate,
			prismaClient
		).catch(error => {
			console.error('[Tournament] Failed to publish official start announcement', error);
			return false;
		});
		if (publication === undefined) {
			const slug = `tournament-${announcementDate.getFullYear()}-${String(announcementDate.getMonth() + 1).padStart(2, '0')}-${String(announcementDate.getDate()).padStart(2, '0')}-${Date.now()}`;

			const params = JSON.stringify({
				edition: tournament.id,
				formatName: tournament.formatName,
				startDate: qualificationStart.toISOString(),
				endDate: qualificationEnd.toISOString(),
				teamSize: tournament.teamSize,
				raceMinimum: tournament.raceMinimum,
				races: tournament.teamRace,
				levelLimit: tournament.levelLimit,
				poison: tournament.poison,
				itemsAllowed: tournament.itemsAllowed
			});

			await newsService.createAdminNews({
				slug,
				type: NewsType.TID_START,
				isPublished: true,
				publishedAt: announcementDate,
				translations: [
					{
						lang: Language.FR,
						title: 'news.tournament.start.title',
						excerpt: `news.tournament.start.excerpt|${params}`,
						content: `news.tournament.start.content|${params}`
					},
					{
						lang: Language.EN,
						title: 'news.tournament.start.title',
						excerpt: `news.tournament.start.excerpt|${params}`,
						content: `news.tournament.start.content|${params}`
					}
				]
			});
		}

		// Programmer et activer automatiquement les 8 jobs du tournoi
		await TournamentManager.scheduleTournamentStepJobs(tournament.id, qualificationStart, prismaClient);
	}

	/**
	 * Sunday 00:00 UTC — week 2.
	 * Closes qualifications, assigns pools and plays immediately the round 0
	 * (M1 and M2 of each pool).
	 */
	static async poolsStartJob(prismaClient = prisma, force = false): Promise<void> {
		const tournament = await TournamentManager.getCurrentTournament(prismaClient);
		if (!tournament) return;
		if (!force && tournament.phase !== TournamentPhase.POOLS) return;

		await TournamentManager.rewardQualification(tournament.id, prismaClient);
		const teams = await TournamentManager.getEligibleTournamentTeams(tournament.id, prismaClient);
		if (teams.length < MIN_DOJO_TEAMS) {
			await prismaClient.$transaction(async tx => {
				await lockDojoEdition(tx, tournament.id);
				await freezeDojoSettlement(tx, tournament.id, [], true);
				await completeDojoSettlement(tx, tournament.id);
				await tx.jobDefinition.updateMany({
					where: {
						key: {
							in: [
								TOURNAMENT_POOLS_START_JOB_KEY,
								TOURNAMENT_POOLS_R1_JOB_KEY,
								TOURNAMENT_POOLS_R2_JOB_KEY,
								TOURNAMENT_FINALS_R0_JOB_KEY,
								TOURNAMENT_FINALS_R1_JOB_KEY,
								TOURNAMENT_FINALS_R2_JOB_KEY,
								TOURNAMENT_FINALS_R3_JOB_KEY,
								TOURNAMENT_FINALS_R4_JOB_KEY
							]
						}
					},
					data: { enabled: false, nextRunAt: null }
				});
			});
			return;
		}
		await TournamentManager.generatePoolBrackets(tournament.id, tournament.schedule.poolsStart, prismaClient);

		const poolsR1Date = new Date(tournament.schedule.poolsStart.getTime() + 12 * 3600 * 1000);
		await prismaClient.tournament.update({
			where: { id: tournament.id },
			data: { nextRound: poolsR1Date }
		});

		// Désactivation du job une fois l'étape passée
		await prismaClient.jobDefinition.updateMany({
			where: { key: TOURNAMENT_POOLS_START_JOB_KEY },
			data: { enabled: false }
		});
	}

	/**
	 * Monday 12:00 UTC — round 1 of the pools (M3 winners, M4 losers).
	 */
	static async poolsRound1Job(prismaClient = prisma, force = false): Promise<void> {
		const tournament = await TournamentManager.getCurrentTournament(prismaClient);
		if (!tournament) return;
		if (!force && tournament.phase !== TournamentPhase.POOLS) return;

		await TournamentManager.schedulePoolRound(1, prismaClient);

		const poolsR2Date = new Date(tournament.schedule.poolsStart.getTime() + 36 * 3600 * 1000);
		await prismaClient.tournament.update({
			where: { id: tournament.id },
			data: { nextRound: poolsR2Date }
		});

		// Désactivation du job une fois l'étape passée
		await prismaClient.jobDefinition.updateMany({
			where: { key: TOURNAMENT_POOLS_R1_JOB_KEY },
			data: { enabled: false }
		});
	}

	/**
	 * Monday 22:00 UTC — round 2 of the pools (M5 decider).
	 */
	static async poolsRound2Job(prismaClient = prisma, force = false): Promise<void> {
		const tournament = await TournamentManager.getCurrentTournament(prismaClient);
		if (!tournament) return;
		if (!force && tournament.phase !== TournamentPhase.POOLS) return;

		await TournamentManager.schedulePoolRound(2, prismaClient);

		// After round 2, all pools are completed → final bracket
		if (tournament) {
			await TournamentManager.generateFinalBracket(tournament.id, prismaClient);

			const finalsR0Date = new Date(tournament.schedule.poolsStart.getTime() + 60 * 3600 * 1000);
			await prismaClient.tournament.update({
				where: { id: tournament.id },
				data: { nextRound: finalsR0Date }
			});
		}

		// Désactivation du job une fois l'étape passée
		await prismaClient.jobDefinition.updateMany({
			where: { key: TOURNAMENT_POOLS_R2_JOB_KEY },
			data: { enabled: false }
		});
	}

	/**
	 * Wednesday 12:00 → Sunday 12:00 UTC — final bracket rounds.
	 */
	static async finalsRoundJob(finalsRound: number, prismaClient = prisma, force = false): Promise<void> {
		const current = await TournamentManager.getCurrentTournament(prismaClient);
		if (!current || (!force && current.phase !== TournamentPhase.FINALS)) return;
		await prismaClient.$transaction(
			async tx => {
				const stage = 'dojo:final-round:' + current.id;
				await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${stage}, 0))`;
				await TournamentManager.runFinalRound(finalsRound, current.id, prismaClient, force);
			},
			{ timeout: 120_000 }
		);
	}

	private static async runFinalRound(finalsRound: number, tournamentId: string, prismaClient = prisma, force = false) {
		const tournament = await TournamentManager.getCurrentTournament(prismaClient);
		if (!tournament || tournament.id !== tournamentId || (!force && tournament.phase !== TournamentPhase.FINALS))
			return;
		const tournamentStep = FINALS_STEP_OFFSET + finalsRound;

		// A failed reward payout must not replay a final already archived on a previous job run.
		const archivedMatches = await prismaClient.fightArchive.findMany({
			where: { tournamentId: tournament.id, tournamentStep },
			select: { metadata: true }
		});
		const playedMatchNumbers = new Set(
			archivedMatches.flatMap(fight => {
				if (!fight.metadata) return [];
				try {
					const matchNumber = (JSON.parse(fight.metadata) as MetaData).matchNumber;
					return typeof matchNumber === 'number' ? [matchNumber] : [];
				} catch {
					return [];
				}
			})
		);

		const dbTournament = await prismaClient.tournament.findUniqueOrThrow({
			where: { id: tournament.id },
			select: { poison: true, itemsAllowed: true }
		});
		if (finalsRound !== 0) {
			const previousStep = FINALS_STEP_OFFSET + finalsRound - 1;
			const previousFights = await prismaClient.fightArchive.findMany({
				where: { tournamentId: tournament.id, tournamentStep: previousStep },
				select: { result: true, tournamentTeamLeftId: true, tournamentTeamRightId: true }
			});
			if (previousFights.length === 0) return;
		}
		// -------------------------------------------------------------------------
		// Round 0 (1/16)
		// -------------------------------------------------------------------------
		if (finalsRound === 0) {
			const seededTeams = await prismaClient.tournamentTeam.findMany({
				where: { tournamentId: tournament.id, finalSeed: { not: null } },
				orderBy: { finalSeed: 'asc' },
				select: { id: true, finalSeed: true }
			});

			const scheduledFor = new Date();

			for (let i = 0; i < 16; i++) {
				if (playedMatchNumbers.has(i)) continue;
				const leftTeam = seededTeams.find(t => t.finalSeed === i + 1);
				const rightTeam = seededTeams.find(t => t.finalSeed === 32 - i);

				if (!leftTeam && !rightTeam) continue;

				await prismaClient.$transaction(tx =>
					TournamentManager.generateAndSaveFight(
						dbTournament,
						leftTeam?.id ?? null,
						rightTeam?.id ?? null,
						TournamentPhase.FINALS,
						tournamentStep,
						scheduledFor,
						-1,
						i,
						tournament.id,
						tx
					)
				);
			}

			const finalsR1Date = new Date(tournament.schedule.poolsStart.getTime() + 84 * 3600 * 1000);
			await prismaClient.tournament.update({
				where: { id: tournament.id },
				data: { nextRound: finalsR1Date }
			});
			return;
		}

		// -------------------------------------------------------------------------
		// Next Rounds (1/8th, 1/4, 1/2, Final)
		// -------------------------------------------------------------------------
		const previousStep = FINALS_STEP_OFFSET + finalsRound - 1;
		const previousFights = await prismaClient.fightArchive.findMany({
			where: { tournamentId: tournament.id, tournamentStep: previousStep },
			select: { result: true, tournamentTeamLeftId: true, tournamentTeamRightId: true, metadata: true }
		});

		if (previousFights.length === 0) return;

		const numMatches = 16 / Math.pow(2, finalsRound);

		const getWinnerOfPrevMatch = (prevMatchNumber: number): string | null => {
			const fight = previousFights.find(f => {
				if (!f.metadata) return false;
				try {
					const meta = JSON.parse(f.metadata as string) as MetaData;
					return meta.matchNumber === prevMatchNumber;
				} catch {
					return false;
				}
			});
			if (!fight) return null;
			return fight.result ? fight.tournamentTeamLeftId : fight.tournamentTeamRightId;
		};

		const scheduledFor = new Date();

		for (let i = 0; i < numMatches; i++) {
			if (playedMatchNumbers.has(i)) continue;
			const left = getWinnerOfPrevMatch(2 * i);
			const right = getWinnerOfPrevMatch(2 * i + 1);

			if (!left && !right) continue;

			await prismaClient.$transaction(tx =>
				TournamentManager.generateAndSaveFight(
					dbTournament,
					left,
					right,
					TournamentPhase.FINALS,
					tournamentStep,
					scheduledFor,
					-1,
					i,
					tournament.id,
					tx
				)
			);
		}

		if (finalsRound === 4) {
			await TournamentManager.rewardTournament(tournament.id, prismaClient);
			const tournamentEndDate = new Date(tournament.schedule.poolsStart.getTime() + 168 * 3600 * 1000);
			await prismaClient.tournament.update({
				where: { id: tournament.id },
				data: { nextRound: tournamentEndDate }
			});
		} else {
			const nextFinalsOffsets = [84, 108, 132, 156]; // R1, R2, R3, R4 in hours from poolsStart
			const nextDate = new Date(
				tournament.schedule.poolsStart.getTime() + nextFinalsOffsets[finalsRound] * 3600 * 1000
			);
			await prismaClient.tournament.update({
				where: { id: tournament.id },
				data: { nextRound: nextDate }
			});
		}

		// Désactivation du job de l'étape passée
		const finalJobKeys = [
			TOURNAMENT_FINALS_R0_JOB_KEY,
			TOURNAMENT_FINALS_R1_JOB_KEY,
			TOURNAMENT_FINALS_R2_JOB_KEY,
			TOURNAMENT_FINALS_R3_JOB_KEY,
			TOURNAMENT_FINALS_R4_JOB_KEY
		];
		const currentKey = finalJobKeys[finalsRound];
		if (currentKey) {
			await prismaClient.jobDefinition.updateMany({
				where: { key: currentKey },
				data: { enabled: false }
			});
		}
	}

	// -------------------------------------------------------------------------
	// Handlers
	// -------------------------------------------------------------------------
	static readonly HANDLERS = {
		[TOURNAMENT_INIT_JOB_KEY]: async () => {
			if (TournamentManager.canCreateEdition()) await TournamentManager.initTournamentJob();
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_POOLS_START_JOB_KEY]: async () => {
			await TournamentManager.poolsStartJob();
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_POOLS_R1_JOB_KEY]: async () => {
			await TournamentManager.poolsRound1Job();
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_POOLS_R2_JOB_KEY]: async () => {
			await TournamentManager.poolsRound2Job();
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_FINALS_R0_JOB_KEY]: async () => {
			await TournamentManager.finalsRoundJob(0);
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_FINALS_R1_JOB_KEY]: async () => {
			await TournamentManager.finalsRoundJob(1);
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_FINALS_R2_JOB_KEY]: async () => {
			await TournamentManager.finalsRoundJob(2);
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_FINALS_R3_JOB_KEY]: async () => {
			await TournamentManager.finalsRoundJob(3);
			return { disable: true, nextRunAt: null };
		},
		[TOURNAMENT_FINALS_R4_JOB_KEY]: async () => {
			await TournamentManager.finalsRoundJob(4);
			return { disable: true, nextRunAt: null };
		}
	};

	// -------------------------------------------------------------------------
	// Pool Logic
	// -------------------------------------------------------------------------

	private static async getEligibleTournamentTeams(
		tournamentId: string,
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	) {
		const tournament = await prismaClient.tournament.findUniqueOrThrow({ where: { id: tournamentId } });
		const allowedRaces = new Set(tournament.teamRace.split(',').map(Number));
		const excluded = new Set<DinozState>([
			DinozState.frozen,
			DinozState.sacrificed,
			DinozState.selling,
			DinozState.unfreezing
		]);
		const teams = await prismaClient.tournamentTeam.findMany({
			where: { tournamentId },
			select: {
				id: true,
				dinoz: { select: { userId: true, level: true, raceId: true, state: true } },
				dojo: { select: { userId: true, reputation: true, DojoChallengeHistory: { select: { victory: true } } } }
			}
		});
		return teams.filter(
			team =>
				team.dojo?.userId &&
				team.dinoz.length === tournament.teamSize &&
				new Set(team.dinoz.map(dinoz => dinoz.raceId)).size >= tournament.raceMinimum &&
				team.dinoz.every(
					dinoz =>
						dinoz.userId === team.dojo?.userId &&
						dinoz.level <= tournament.levelLimit &&
						allowedRaces.has(dinoz.raceId) &&
						(dinoz.state === null || !excluded.has(dinoz.state))
				)
		);
	}

	static async generatePoolBrackets(tournamentId: string, poolsStart: Date, prismaClient = prisma): Promise<void> {
		await prismaClient.$transaction(
			async tx => {
				await lockDojoEdition(tx, tournamentId);
				await TournamentManager.generatePoolBracketsTx(tournamentId, poolsStart, tx);
			},
			{ timeout: 120_000 }
		);
	}

	private static async generatePoolBracketsTx(
		tournamentId: string,
		poolsStart: Date,
		prismaClient: Prisma.TransactionClient
	) {
		const alreadyAssigned = await prismaClient.tournamentTeam.count({
			where: { tournamentId, poolNumber: { not: null } }
		});
		if (alreadyAssigned > 0) return;
		const maxTeamsCount = POOL_COUNT * POOL_SIZE;
		const teams = await TournamentManager.getEligibleTournamentTeams(tournamentId, prismaClient);
		if (teams.length < MIN_DOJO_TEAMS) return;

		const teamsWithScore = teams.map(team => {
			const reputation = team.dojo?.reputation ?? 0;
			const history = team.dojo?.DojoChallengeHistory ?? [];

			const totalMatches = history.length;
			const victoryCount = history.filter(h => h.victory).length;

			const worthRatio = totalMatches > 0 ? victoryCount / totalMatches : 0;
			const worth = Math.trunc(worthRatio * 10000) / 100;

			const score = reputation * worth;

			return {
				id: team.id,
				score
			};
		});

		const sortedTeams = teamsWithScore.sort((a, b) => {
			if (b.score !== a.score) {
				return b.score - a.score;
			}
			return Math.random() - 0.5;
		});

		const selectedTeams = sortedTeams.slice(0, maxTeamsCount);

		const tournament = await prismaClient.tournament.findUniqueOrThrow({
			where: { id: tournamentId },
			select: { poison: true, itemsAllowed: true }
		});

		const shuffledTeamIds: string[] = selectedTeams.map(t => t.id).sort(() => Math.random() - 0.5);

		const poolOrder = Array.from({ length: POOL_COUNT }, (_, i) => i).sort(() => Math.random() - 0.5);

		const SLOT_PRIORITY = [0, 2, 1, 3];
		const pools: (string | null)[][] = Array.from({ length: POOL_COUNT }, () => [null, null, null, null]);

		shuffledTeamIds.forEach((teamId, index) => {
			const wave = Math.floor(index / POOL_COUNT);
			const poolIndex = poolOrder[index % POOL_COUNT];
			const slotIndex = SLOT_PRIORITY[wave];
			pools[poolIndex][slotIndex] = teamId;
		});

		const scheduledFor = new Date(poolsStart);

		for (let poolNumber = 0; poolNumber < POOL_COUNT; poolNumber++) {
			const [seedA, seedB, seedC, seedD] = pools[poolNumber] as [
				string | null,
				string | null,
				string | null,
				string | null
			];

			const realTeams = [seedA, seedB, seedC, seedD].filter((id): id is string => id !== null);
			await Promise.all(
				realTeams.map(id => prismaClient.tournamentTeam.update({ where: { id }, data: { poolNumber } }))
			);

			for (const plan of POOL_MATCH_PLAN.filter(p => p.round === 0)) {
				const leftId = plan.matchNumber === 1 ? seedA : seedC;
				const rightId = plan.matchNumber === 1 ? seedB : seedD;

				if (!leftId && !rightId) continue;

				await TournamentManager.generateAndSaveFight(
					tournament,
					leftId,
					rightId,
					TournamentPhase.POOLS,
					plan.round,
					scheduledFor,
					poolNumber,
					plan.matchNumber,
					tournamentId,
					prismaClient
				);
				await TournamentManager.applyPoolResult(leftId, rightId, plan, prismaClient);
			}
		}
	}

	/**
	 * Plays the matches of a given pool round (1 or 2) and applies the results.
	 */
	private static async schedulePoolRound(round: number, prismaClient = prisma): Promise<void> {
		const tournament = await TournamentManager.getCurrentTournament(prismaClient);
		if (!tournament) return;

		await prismaClient.$transaction(
			async tx => {
				await lockDojoEdition(tx, tournament.id);
				const archived = await tx.fightArchive.count({ where: { tournamentId: tournament.id, tournamentStep: round } });
				if (archived) return;
				await TournamentManager.schedulePoolRoundTx(round, tournament.id, tx);
			},
			{ timeout: 120_000 }
		);
	}

	private static async schedulePoolRoundTx(
		round: number,
		tournamentId: string,
		prismaClient: Prisma.TransactionClient
	) {
		const dbTournament = await prismaClient.tournament.findUniqueOrThrow({
			where: { id: tournamentId },
			select: { poison: true, itemsAllowed: true }
		});

		const prevRound = round - 1;
		const winners = await TournamentManager.getWinnersFromRound(prevRound, tournamentId, prismaClient);
		const losers = await TournamentManager.getLosersFromRound(prevRound, tournamentId, prismaClient);

		const scheduledFor = new Date();

		for (let poolNumber = 0; poolNumber < POOL_COUNT; poolNumber++) {
			for (const plan of POOL_MATCH_PLAN.filter(p => p.round === round)) {
				const leftTeamId = TournamentManager.resolveDependent(plan.leftFrom!, winners, losers, poolNumber);
				const rightTeamId = TournamentManager.resolveDependent(plan.rightFrom!, winners, losers, poolNumber);

				if (!leftTeamId && !rightTeamId) continue;

				await TournamentManager.generateAndSaveFight(
					dbTournament,
					leftTeamId,
					rightTeamId,
					TournamentPhase.POOLS,
					round,
					scheduledFor,
					poolNumber,
					plan.matchNumber,
					tournamentId,
					prismaClient
				);
				await TournamentManager.applyPoolResult(leftTeamId, rightTeamId, plan, prismaClient);
			}
		}
	}

	// -------------------------------------------------------------------------
	// Bracket final
	// -------------------------------------------------------------------------

	static async generateFinalBracket(tournamentId: string, prismaClient = prisma): Promise<void> {
		const alreadySeeded = await prismaClient.tournamentTeam.count({
			where: { tournamentId, finalSeed: { not: null } }
		});
		if (alreadySeeded > 0) return;

		const qualified = await prismaClient.tournamentTeam.findMany({
			where: { tournamentId, poolQualified: true },
			select: { id: true, poolWins: true, poolLosses: true }
		});
		if (qualified.length === 0) return;

		const twoZero = qualified.filter(t => t.poolLosses === 0);
		const twoOne = qualified.filter(t => t.poolLosses > 0);

		const shuffle = <T>(arr: T[]) => [...arr].sort(() => Math.random() - 0.5);
		const twoZeroShuffled = shuffle(twoZero);
		const twoOneShuffled = shuffle(twoOne);

		const MATCH_DISTRIBUTION_ORDER = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
		const LEFT_SEEDS = MATCH_DISTRIBUTION_ORDER.map(m => m + 1);
		const RIGHT_SEEDS = MATCH_DISTRIBUTION_ORDER.map(m => 32 - (15 - m));
		const FINAL_SEED_ORDER = [...LEFT_SEEDS, ...RIGHT_SEEDS];

		const allTeams = [...twoZeroShuffled, ...twoOneShuffled].slice(0, 32);

		const updates: Promise<any>[] = allTeams.map((team, i) =>
			prismaClient.tournamentTeam.update({
				where: { id: team.id },
				data: { finalSeed: FINAL_SEED_ORDER[i] }
			})
		);

		await Promise.all(updates);
	}

	// -------------------------------------------------------------------------
	// Helpers propagation
	// -------------------------------------------------------------------------

	static async getWinnersFromRound(
		round: number,
		tournamentId: string,
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	): Promise<RawTournamentMatch[]> {
		const fights = await prismaClient.fightArchive.findMany({
			where: { tournamentId, tournamentStep: round },
			select: { tournamentTeamLeftId: true, tournamentTeamRightId: true, result: true, metadata: true }
		});
		return fights
			.filter(f => f.metadata)
			.map(f => {
				const meta = JSON.parse(f.metadata as string) as MetaData;
				return {
					team: f.result ? f.tournamentTeamLeftId : f.tournamentTeamRightId,
					poolNumber: meta.poolNumber,
					matchNumber: meta.matchNumber
				};
			});
	}

	static async getLosersFromRound(
		round: number,
		tournamentId: string,
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	): Promise<RawTournamentMatch[]> {
		const fights = await prismaClient.fightArchive.findMany({
			where: { tournamentId, tournamentStep: round },
			select: { tournamentTeamLeftId: true, tournamentTeamRightId: true, result: true, metadata: true }
		});
		return fights
			.filter(f => f.metadata)
			.map(f => {
				const meta = JSON.parse(f.metadata as string) as MetaData;
				return {
					team: f.result ? f.tournamentTeamRightId : f.tournamentTeamLeftId,
					poolNumber: meta.poolNumber,
					matchNumber: meta.matchNumber
				};
			});
	}

	private static resolveDependent(
		dep: MatchDep,
		winners: RawTournamentMatch[],
		losers: RawTournamentMatch[],
		poolNumber: number
	): string | null {
		const source = dep.result === 'winner' ? winners : losers;
		return source.find(m => m.poolNumber === poolNumber && m.matchNumber === dep.matchNumber)?.team ?? null;
	}

	// -------------------------------------------------------------------------
	// Pool record updates
	// -------------------------------------------------------------------------

	static async applyPoolResult(
		leftTeamId: string | null,
		rightTeamId: string | null,
		plan: PoolMatchPlan,
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	): Promise<void> {
		if (!leftTeamId || !rightTeamId) {
			const realTeamId = leftTeamId ?? rightTeamId;
			if (!realTeamId) return;
			const team = await prismaClient.tournamentTeam.update({
				where: { id: realTeamId },
				data: { poolWins: { increment: 1 } }
			});
			if (team.poolWins >= POOL_WIN_COUNT) {
				await prismaClient.tournamentTeam.update({ where: { id: realTeamId }, data: { poolQualified: true } });
			}
			return;
		}

		const fight = await prismaClient.fightArchive.findFirst({
			where: { tournamentTeamLeftId: leftTeamId, tournamentTeamRightId: rightTeamId },
			orderBy: { tournamentStep: 'desc' },
			select: { result: true }
		});
		if (!fight) return;

		const winnerId = fight.result ? leftTeamId : rightTeamId;
		const loserId = fight.result ? rightTeamId : leftTeamId;

		const [winner, loser] = await Promise.all([
			prismaClient.tournamentTeam.update({ where: { id: winnerId }, data: { poolWins: { increment: 1 } } }),
			prismaClient.tournamentTeam.update({ where: { id: loserId }, data: { poolLosses: { increment: 1 } } })
		]);

		await Promise.all(
			[
				winner.poolWins >= POOL_WIN_COUNT &&
					prismaClient.tournamentTeam.update({ where: { id: winnerId }, data: { poolQualified: true } }),
				loser.poolLosses >= POOL_LOSS_COUNT &&
					prismaClient.tournamentTeam.update({ where: { id: loserId }, data: { poolEliminated: true } })
			].filter(Boolean) as Promise<any>[]
		);
	}

	// -------------------------------------------------------------------------
	// Fight creation
	// -------------------------------------------------------------------------

	private static async generateAndSaveFight(
		tournamentRules: { poison: boolean; itemsAllowed: boolean },
		team1Id: string | null,
		team2Id: string | null,
		phase: TournamentPhase,
		round: number,
		scheduledFor: Date,
		poolNumber: number,
		matchNumber: number,
		tournamentId: string,
		prismaClient: typeof prisma | Prisma.TransactionClient = prisma
	): Promise<boolean> {
		const isBye = !team1Id || !team2Id;
		const leftWonBye = !team1Id ? false : true;

		const getDinozIds = async (teamId: string) => {
			const team = await prismaClient.tournamentTeam.findUniqueOrThrow({
				where: { id: teamId },
				select: { dinoz: { select: { id: true } } }
			});
			return team.dinoz.map(d => d.id);
		};

		let team1Dinoz = team1Id ? await getDinozForDojoFight(await getDinozIds(team1Id)) : [];
		let team2Dinoz = team2Id ? await getDinozForDojoFight(await getDinozIds(team2Id)) : [];

		if (isBye) {
			const metadata: MetaData = {
				phase,
				round,
				poolNumber,
				matchNumber,
				scheduledFor: scheduledFor.toISOString(),
				team1Id,
				team2Id,
				place: PlaceEnum.DOJO
			};
			const fighters = [
				...team1Dinoz.map(d => ({
					id: d.id,
					type: 'dinoz',
					name: d.name,
					display: d.display,
					attacker: true,
					maxHp: d.maxLife,
					startingHp: d.life,
					energy: 0,
					maxEnergy: 0,
					energyRecovery: 0,
					dark: false,
					size: 100,
					entrance: 0
				})),
				...team2Dinoz.map(d => ({
					id: d.id,
					type: 'dinoz',
					name: d.name,
					display: d.display,
					attacker: false,
					maxHp: d.maxLife,
					startingHp: d.life,
					energy: 0,
					maxEnergy: 0,
					energyRecovery: 0,
					dark: false,
					size: 100,
					entrance: 0
				}))
			];
			await prismaClient.fightArchive.create({
				data: {
					fighters: JSON.stringify(fighters),
					steps: '[]',
					seed: 'bye',
					result: leftWonBye,
					tournamentStep: round,
					Tournament: { connect: { id: tournamentId } },
					metadata: JSON.stringify(metadata),
					tournamentTeamLeft: team1Id ? { connect: { id: team1Id } } : undefined,
					tournamentTeamRight: team2Id ? { connect: { id: team2Id } } : undefined,
					leftUser:
						team1Dinoz.length > 0 && team1Dinoz[0].userId ? { connect: { id: team1Dinoz[0].userId } } : undefined,
					rightUser:
						team2Dinoz.length > 0 && team2Dinoz[0].userId ? { connect: { id: team2Dinoz[0].userId } } : undefined
				}
			});
			return leftWonBye;
		}

		const prepDinoz = (dinoz: typeof team1Dinoz) => {
			dinoz.forEach(d => {
				if (tournamentRules.itemsAllowed) {
					d.items = d.items.filter(i => Object.values(itemList).find(item => item.itemId === i.itemId));
				} else {
					d.items = [];
				}
				d.life = d.maxLife;
				d.skills = d.skills.filter(
					s => s.skillId !== Skill.TROU_NOIR && s.skillId !== Skill.HYPNOSE && s.skillId !== Skill.SYLPHIDES
				);
			});
		};
		prepDinoz(team1Dinoz);
		prepDinoz(team2Dinoz);

		const rules: FightRules = {
			...TOURNAMENT_RULES,
			poisonEnabled: tournamentRules.poison,
			canUseEquipment: tournamentRules.itemsAllowed
		};
		let fight = calculateFightBetweenPlayers(rules, team1Dinoz, false, team2Dinoz, false, PlaceEnum.DOJO);

		const computeWinner = () => {
			const left = fight.stats.attack.endingHp * fight.stats.defense.startingHp;
			const right = fight.stats.defense.endingHp * fight.stats.attack.startingHp;
			return fight.outcome === FightOutcome.AttackerWin || (fight.outcome === FightOutcome.Timeout && left > right);
		};

		let leftWon = computeWinner();
		let retryCounter = 0;
		while (fight.outcome === FightOutcome.Tie && retryCounter < 5) {
			fight = calculateFightBetweenPlayers(rules, team1Dinoz, false, team2Dinoz, false, PlaceEnum.DOJO);
			leftWon = computeWinner();
			retryCounter++;
		}

		const metadata: MetaData = {
			phase,
			round,
			poolNumber,
			matchNumber,
			scheduledFor: scheduledFor.toISOString(),
			team1Id,
			team2Id,
			place: PlaceEnum.DOJO
		};

		await prismaClient.fightArchive.create({
			data: {
				fighters: JSON.stringify(
					fight.fighters.map(f => ({
						id: f.id,
						type: f.type,
						name: f.name,
						display: f.display,
						attacker: f.attacker,
						maxHp: f.maxHp,
						startingHp: f.startingHp,
						energy: f.energy,
						maxEnergy: f.maxEnergy,
						energyRecovery: f.energyRecovery,
						dark: f.dark,
						size: f.size,
						entrance: f.entrance
					}))
				),
				steps: fight.steps ? JSON.stringify(fight.steps) : '[]',
				seed: fight.seed,
				result: leftWon,
				tournamentStep: round,
				Tournament: { connect: { id: tournamentId } },
				metadata: JSON.stringify(metadata),
				tournamentTeamLeft: team1Id ? { connect: { id: team1Id } } : undefined,
				tournamentTeamRight: team2Id ? { connect: { id: team2Id } } : undefined,
				leftUser: team1Dinoz.length > 0 && team1Dinoz[0].userId ? { connect: { id: team1Dinoz[0].userId } } : undefined,
				rightUser: team2Dinoz.length > 0 && team2Dinoz[0].userId ? { connect: { id: team2Dinoz[0].userId } } : undefined
			}
		});

		if (tournamentRules.itemsAllowed) {
			for (const fighter of [...fight.attackers, ...fight.defenders]) {
				for (const itemUsed of fighter.itemsUsed) {
					const itemRef = itemList[itemUsed];
					const isPermanentItem = itemUsed === Item.GOLDEN_NAPODINO || itemUsed === Item.BAMBOO_FRIEND;
					if (itemRef && itemRef.itemType === ItemType.CLASSIC && !isPermanentItem) {
						await removeItemFromDinoz(fighter.dinozId, itemUsed, prismaClient);
					}
					if (itemUsed === Item.SCALE && fighter.dinozId) {
						await dischargeDinozScale(fighter.dinozId, prismaClient);
					}
				}
			}
		}

		return leftWon;
	}

	// -------------------------------------------------------------------------
	// Rewards distribution
	// -------------------------------------------------------------------------

	private static async getFinalsEliminationRanking(
		tournamentId: string,
		prismaClient = prisma
	): Promise<{ teamId: string; dojoId: string | null }[]> {
		const finalStep = FINALS_STEP_OFFSET + 4;

		const finalsFights = await prismaClient.fightArchive.findMany({
			where: { tournamentId, tournamentStep: { gte: FINALS_STEP_OFFSET } },
			select: {
				tournamentStep: true,
				result: true,
				metadata: true,
				tournamentTeamLeftId: true,
				tournamentTeamRightId: true,
				tournamentTeamLeft: { select: { dojoId: true } },
				tournamentTeamRight: { select: { dojoId: true } }
			}
		});

		const byStep = new Map<number, typeof finalsFights>();
		for (const f of finalsFights) {
			const arr = byStep.get(f.tournamentStep) ?? [];
			arr.push(f);
			byStep.set(f.tournamentStep, arr);
		}

		const ranking: { teamId: string; dojoId: string | null }[] = [];

		const finalFight = byStep.get(finalStep)?.[0];
		if (finalFight) {
			const winnerId = finalFight.result ? finalFight.tournamentTeamLeftId : finalFight.tournamentTeamRightId;
			const loserId = finalFight.result ? finalFight.tournamentTeamRightId : finalFight.tournamentTeamLeftId;
			const winnerDojo = finalFight.result
				? finalFight.tournamentTeamLeft?.dojoId
				: finalFight.tournamentTeamRight?.dojoId;
			const loserDojo = finalFight.result
				? finalFight.tournamentTeamRight?.dojoId
				: finalFight.tournamentTeamLeft?.dojoId;
			if (winnerId) ranking.push({ teamId: winnerId, dojoId: winnerDojo ?? null });
			if (loserId) ranking.push({ teamId: loserId, dojoId: loserDojo ?? null });
		}

		for (let step = finalStep - 1; step >= FINALS_STEP_OFFSET; step--) {
			const fights = (byStep.get(step) ?? []).slice().sort((a, b) => {
				const ma = (JSON.parse(a.metadata ?? '{}') as MetaData).matchNumber ?? 0;
				const mb = (JSON.parse(b.metadata ?? '{}') as MetaData).matchNumber ?? 0;
				return ma - mb;
			});
			for (const f of fights) {
				const loserId = f.result ? f.tournamentTeamRightId : f.tournamentTeamLeftId;
				const loserDojo = f.result ? f.tournamentTeamRight?.dojoId : f.tournamentTeamLeft?.dojoId;
				if (loserId) ranking.push({ teamId: loserId, dojoId: loserDojo ?? null });
			}
		}

		return ranking;
	}

	private static async getPoolEliminatedTeams(
		tournamentStep: number,
		matchNumber: number,
		tournamentId: string,
		prismaClient = prisma
	): Promise<{ teamId: string; dojoId: string | null }[]> {
		const fights = await prismaClient.fightArchive.findMany({
			where: { tournamentId, tournamentStep },
			select: {
				result: true,
				metadata: true,
				tournamentTeamLeftId: true,
				tournamentTeamRightId: true,
				tournamentTeamLeft: { select: { dojoId: true } },
				tournamentTeamRight: { select: { dojoId: true } }
			}
		});

		return fights
			.map(f => ({ ...f, meta: JSON.parse(f.metadata ?? '{}') as MetaData }))
			.filter(f => f.meta.matchNumber === matchNumber)
			.sort((a, b) => (a.meta.poolNumber ?? 0) - (b.meta.poolNumber ?? 0))
			.map(f => {
				const loserId = f.result ? f.tournamentTeamRightId : f.tournamentTeamLeftId;
				const loserDojo = f.result ? f.tournamentTeamRight?.dojoId : f.tournamentTeamLeft?.dojoId;
				return { teamId: loserId, dojoId: loserDojo ?? null };
			})
			.filter((t): t is { teamId: string; dojoId: string | null } => !!t.teamId);
	}

	private static async rewardQualification(tournamentId: string, prismaClient = prisma) {
		const rankings = await prismaClient.ranking.findMany({
			where: { dojo: { gt: 1 } },
			select: { dojo: true, userId: true }
		});
		for (const { userId, dojo: score } of rankings) {
			if (!userId) continue;
			await prismaClient.$transaction(async tx => {
				await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
				const claimed = await tx.$executeRaw`
					INSERT INTO "DojoQualificationPayment" ("tournamentId", "userId", "score")
					VALUES (${tournamentId}::uuid, ${userId}::uuid, ${score}) ON CONFLICT DO NOTHING`;
				if (!claimed) return;
				const gold = score >= 2500 ? 225000 : score >= 2000 ? 125000 : score >= 1000 ? 50000 : 0;
				const tickets = Math.floor(score / 25);
				const rewards: Array<{ rewardType: RewardEnum; value: number; quantity?: number }> = [
					{ rewardType: RewardEnum.GOLD, value: gold },
					{ rewardType: RewardEnum.TREASURE_TICKET, value: tickets }
				];
				if (gold) await addMoney(userId, gold, tx);
				if (tickets) await addTreasureTicketTx(tx, userId, tickets);
				const items = score >= 2500 ? [Item.BOX_EPIC, Item.GOLDEN_NAPODINO] : score >= 2000 ? [Item.BOX_EPIC] : [];
				for (const itemId of items) {
					if (await deliverDojoItem(tx, tournamentId, userId, 'qualification', itemId, 1)) {
						rewards.push({ rewardType: RewardEnum.ITEM, value: itemId, quantity: 1 });
					}
				}
				await tx.notification.create({
					data: { userId, type: NotificationType.NEW_REWARD, content: JSON.stringify(rewards) }
				});
			});
		}
	}

	private static async rewardTournament(tournamentId: string, prismaClient = prisma) {
		const finalsRanking = await TournamentManager.getFinalsEliminationRanking(tournamentId, prismaClient);
		const oneTwoLosers = await TournamentManager.getPoolEliminatedTeams(2, 5, tournamentId, prismaClient);
		const zeroTwoLosers = await TournamentManager.getPoolEliminatedTeams(1, 4, tournamentId, prismaClient);
		const ranking = new Set<string>();
		for (const { dojoId } of [...finalsRanking, ...oneTwoLosers, ...zeroTwoLosers]) {
			if (!dojoId) continue;
			const dojo = await prismaClient.dojo.findUnique({ where: { id: dojoId }, select: { userId: true } });
			if (dojo) ranking.add(dojo.userId);
		}
		const assigned = await prismaClient.tournamentTeam.count({ where: { tournamentId, poolNumber: { not: null } } });
		if (assigned < MIN_DOJO_TEAMS || ranking.size !== assigned) {
			throw new Error('Dojo final ranking does not account for every eligible team');
		}
		const settlement = await prismaClient.$transaction(async tx => {
			await lockDojoEdition(tx, tournamentId);
			return freezeDojoSettlement(tx, tournamentId, [...ranking], false);
		});
		for (const [position, userId] of settlement.ranking.entries()) {
			await grantTournamentPrize(
				{ tournamentId, userId, rank: position + 1, cashPrice: settlement.base },
				prismaClient
			);
		}
		await prismaClient.$transaction(tx => completeDojoSettlement(tx, tournamentId));
		await TournamentManager.createTournamentEndNews(tournamentId, finalsRanking, prismaClient);
	}

	private static async createTournamentEndNews(
		tournamentId: string,
		finalsRanking: { teamId: string; dojoId: string | null }[],
		prismaClient = prisma
	) {
		let winnerName = '???';
		let runnerUpName = '???';

		if (finalsRanking[0]?.dojoId) {
			const winnerDojo = await prismaClient.dojo.findUnique({
				where: { id: finalsRanking[0].dojoId },
				select: { user: { select: { name: true } } }
			});
			if (winnerDojo?.user?.name) {
				winnerName = winnerDojo.user.name;
			}
		}

		if (finalsRanking[1]?.dojoId) {
			const runnerUpDojo = await prismaClient.dojo.findUnique({
				where: { id: finalsRanking[1].dojoId },
				select: { user: { select: { name: true } } }
			});
			if (runnerUpDojo?.user?.name) {
				runnerUpName = runnerUpDojo.user.name;
			}
		}

		const finalFight = await prismaClient.fightArchive.findFirst({
			where: {
				tournamentId,
				tournamentStep: FINALS_STEP_OFFSET + 4
			},
			select: { id: true }
		});

		const now = new Date();
		const publishedAt = new Date(now.getTime() + 12 * 3600 * 1000);
		const publication = await publishOfficialEventNews('dojo-end', tournamentId, publishedAt, prismaClient).catch(
			error => {
				console.error('[Tournament] Failed to publish official end announcement', error);
				return false;
			}
		);
		if (publication !== undefined) return;
		const slug = `tournament-end-${tournamentId}-${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
		const params = JSON.stringify({
			winner: winnerName,
			runnerUp: runnerUpName,
			tournamentId,
			finalFightId: finalFight?.id
		});

		try {
			await newsService.createAdminNews({
				slug,
				type: NewsType.TID_END,
				isPublished: true,
				publishedAt: publishedAt,
				translations: [
					{
						lang: Language.FR,
						title: 'news.tournament.end.title',
						excerpt: `news.tournament.end.excerpt|${params}`,
						content: `news.tournament.end.content|${params}`
					},
					{
						lang: Language.EN,
						title: 'news.tournament.end.title',
						excerpt: `news.tournament.end.excerpt|${params}`,
						content: `news.tournament.end.content|${params}`
					}
				]
			});
		} catch (e) {
			if ((e as Error).message && !(e as Error).message.includes('Unique constraint failed')) {
				console.error('Failed to create tournament end news:', e);
			}
		}
	}
}

export default TournamentManager;
