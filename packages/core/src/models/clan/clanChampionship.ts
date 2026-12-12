/**
 * Clan Championship: the calendar, the group phase and the final phases.
 * Pure rules shared by the server (which applies them) and the client (which shows them).
 *
 * Every two months the clans that registered play a group phase of several rounds, one board
 * battle per round against a rival drawn at random. The best clans then meet in knock-out finals,
 * the first against the last, the second against the one before last, and so on.
 */
import {
	CLAN_BATTLE_DRAW_POINTS,
	CLAN_BATTLE_DURATION_MS,
	CLAN_BATTLE_LOSS_POINTS,
	CLAN_BATTLE_WIN_POINTS
} from './clanBattle.js';
import { Reward } from '../rewards/rewardList.js';

/** Rounds of the group phase. */
export const CLAN_CHAMPIONSHIP_GROUP_ROUNDS = 4;
/** Clans that go through to the final phases, at most. */
export const CLAN_CHAMPIONSHIP_FINALISTS = 8;
/** Points for a clan left without a rival in a round of the group phase. */
export const CLAN_CHAMPIONSHIP_BYE_POINTS = 2;
/** Time the clans have to register. */
export const CLAN_CHAMPIONSHIP_REGISTRATION_MS = 72 * 60 * 60 * 1000;
/** Each round lasts as long as its battles. */
export const CLAN_CHAMPIONSHIP_ROUND_MS = CLAN_BATTLE_DURATION_MS;
/** Rest between the end of a round's battles and the start of the next round's. */
export const CLAN_CHAMPIONSHIP_REST_MS = 24 * 60 * 60 * 1000;
/** How long the championship stays among a clan's tabs after the final. */
export const CLAN_CHAMPIONSHIP_SHOWN_AFTER_MS = 72 * 60 * 60 * 1000;

/**
 * When the next round's battles start: a full rest after the last battle of the round just
 * played ended, and never in the past, so a late count does not shorten the next battles.
 */
export function nextClanChampionshipRoundStart(lastBattleEnd: Date | null, now: Date): Date {
	const base = lastBattleEnd?.getTime() ?? now.getTime();
	return new Date(Math.max(now.getTime(), base + CLAN_CHAMPIONSHIP_REST_MS));
}

// The calendar follows the game's own time, UTC, like the clock players see at the top of the page.
const REGISTRATION_DAY = 12;
const START_DAY = 15;
const START_HOUR = 20;
/** One championship every two months: February, April, June, August, October and December. */
const isChampionshipMonth = (month: number) => month % 2 === 1;

export type ClanChampionshipPhase = 'registration' | 'groups' | 'finals' | 'finished';

export interface ClanChampionshipWindow {
	/** The 12th at 00:00 UTC: the flag appears and registration opens. */
	registrationAt: Date;
	registrationEndAt: Date;
	/** The 15th at 20:00 UTC: the first round is drawn. */
	startAt: Date;
}

function windowOf(year: number, month: number): ClanChampionshipWindow {
	const registrationAt = new Date(Date.UTC(year, month, REGISTRATION_DAY));
	return {
		registrationAt,
		registrationEndAt: new Date(registrationAt.getTime() + CLAN_CHAMPIONSHIP_REGISTRATION_MS),
		startAt: new Date(Date.UTC(year, month, START_DAY, START_HOUR))
	};
}

/** The championship whose registration has opened and which has not started yet, if there is one. */
export function openClanChampionshipWindow(now: Date): ClanChampionshipWindow | null {
	// Looking one month back and forth covers every time zone and the turn of the year.
	for (let offset = -1; offset <= 1; offset++) {
		const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
		if (!isChampionshipMonth(month.getUTCMonth())) continue;
		const window = windowOf(month.getUTCFullYear(), month.getUTCMonth());
		if (window.registrationAt <= now && now < window.startAt) return window;
	}
	return null;
}

/** The next championship whose registration has not opened yet. */
export function nextClanChampionshipWindow(now: Date): ClanChampionshipWindow {
	for (let offset = 0; ; offset++) {
		const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
		if (!isChampionshipMonth(month.getUTCMonth())) continue;
		const window = windowOf(month.getUTCFullYear(), month.getUTCMonth());
		if (window.registrationAt > now) return window;
	}
}

export interface ClanChampionshipStanding {
	clanId: number;
	points: number;
	wins: number;
	draws: number;
	losses: number;
	byes: number;
	/** Board points scored and conceded over the group phase: they break ties. */
	scoreFor: number;
	scoreAgainst: number;
}

/**
 * The group table, best first: points, then the difference of board points, then the board points
 * scored. Clans still level keep the order they came in (their registration order).
 */
export function rankClanChampionship<T extends ClanChampionshipStanding>(standings: T[]): T[] {
	return [...standings].sort(
		(a, b) =>
			b.points - a.points ||
			b.scoreFor - b.scoreAgainst - (a.scoreFor - a.scoreAgainst) ||
			b.scoreFor - a.scoreFor
	);
}

export interface ClanChampionshipDraw {
	pairs: [number, number][];
	/** The clan left without a rival when the number of clans is odd. */
	bye: number | null;
}

const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

function shuffled<T>(items: T[], random: () => number): T[] {
	const result = [...items];
	for (let i = result.length - 1; i > 0; i--) {
		const j = Math.floor(random() * (i + 1));
		[result[i], result[j]] = [result[j], result[i]];
	}
	return result;
}

/**
 * Draws one round of the group phase at random. Among a number of random draws it keeps the one
 * that repeats the fewest earlier pairings and gives the fewest second byes, so a clan does not
 * meet the same rival twice while another choice exists.
 *
 * @param played pairings of the earlier rounds
 * @param hadBye clans that were already left without a rival
 */
export function drawClanChampionshipRound(
	clans: number[],
	played: [number, number][],
	hadBye: number[],
	random: () => number
): ClanChampionshipDraw {
	const seen = new Set(played.map(([a, b]) => pairKey(a, b)));
	const rested = new Set(hadBye);
	let best: ClanChampionshipDraw = { pairs: [], bye: null };
	let bestCost = Infinity;
	for (let attempt = 0; attempt < 200 && bestCost > 0; attempt++) {
		const order = shuffled(clans, random);
		const bye = order.length % 2 === 1 ? order.pop()! : null;
		const pairs: [number, number][] = [];
		for (let i = 0; i < order.length; i += 2) pairs.push([order[i], order[i + 1]]);
		const cost =
			pairs.filter(([a, b]) => seen.has(pairKey(a, b))).length + (bye !== null && rested.has(bye) ? 1 : 0);
		if (cost < bestCost) {
			best = { pairs, bye };
			bestCost = cost;
		}
	}
	return best;
}

/** Points a clan takes from a battle of the group phase. */
export function clanChampionshipPoints(own: number, opposing: number): number {
	if (own > opposing) return CLAN_BATTLE_WIN_POINTS;
	return own === opposing ? CLAN_BATTLE_DRAW_POINTS : CLAN_BATTLE_LOSS_POINTS;
}

/** A tie of the final phases: `null` on a side is a free pass for the clan on the other side. */
export type ClanChampionshipTie = [number | null, number | null];

// Order of the seeds in the first final round, so the best two can only meet in the final.
const SEED_ORDER: Record<number, number[]> = {
	2: [1, 2],
	4: [1, 4, 2, 3],
	8: [1, 8, 4, 5, 2, 7, 3, 6]
};

/**
 * First round of the final phases for the clans of the group table, best first. The best
 * `CLAN_CHAMPIONSHIP_FINALISTS` go through: first against last, second against the one before
 * last… With fewer clans than places, the best ones pass straight to the next round.
 */
export function clanChampionshipBracket(ranked: number[]): ClanChampionshipTie[] {
	const finalists = ranked.slice(0, CLAN_CHAMPIONSHIP_FINALISTS);
	if (finalists.length < 2) return [];
	const size = finalists.length <= 2 ? 2 : finalists.length <= 4 ? 4 : 8;
	const seeds = SEED_ORDER[size].map(seed => finalists[seed - 1] ?? null);
	const ties: ClanChampionshipTie[] = [];
	for (let i = 0; i < size; i += 2) ties.push([seeds[i], seeds[i + 1]]);
	return ties;
}

/** Next final round: the winners of two neighbouring ties meet. */
export function nextClanChampionshipTies(winners: (number | null)[]): ClanChampionshipTie[] {
	const ties: ClanChampionshipTie[] = [];
	for (let i = 0; i < winners.length; i += 2) ties.push([winners[i] ?? null, winners[i + 1] ?? null]);
	return ties;
}

/** Name of a final round by its number of ties: 4 quarter-finals, 2 semi-finals, 1 final. */
export type ClanChampionshipStage = 'quarter' | 'semi' | 'final';
export function clanChampionshipStage(ties: number): ClanChampionshipStage {
	return ties >= 4 ? 'quarter' : ties === 2 ? 'semi' : 'final';
}

export interface ClanChampionshipMatchView {
	id: number;
	round: number;
	slot: number;
	left: { clanId: number; name: string } | null;
	right: { clanId: number; name: string } | null;
	/** The board battle, once it exists; a free pass has none. */
	battleId: number | null;
	leftScore: number | null;
	rightScore: number | null;
	status: 'bye' | 'scheduled' | 'active' | 'finished';
	winnerClanId: number | null;
}

export interface ClanChampionshipStandingView extends ClanChampionshipStanding {
	name: string;
	played: number;
}

export interface ClanChampionshipView {
	id: number;
	phase: ClanChampionshipPhase;
	/** 0 during registration, 1 to `groupRounds` in the group phase, higher in the finals. */
	round: number;
	groupRounds: number;
	registrationAt: string;
	registrationEndAt: string;
	startAt: string;
	serverTime: string;
	standings: ClanChampionshipStandingView[];
	matches: ClanChampionshipMatchView[];
	champion: { clanId: number; name: string } | null;
	viewer: {
		clanId: number | null;
		registered: boolean;
		/** Whether the viewer may register their clan right now. */
		canRegister: boolean;
	};
}

export interface ClanChampionshipOverview {
	championship: ClanChampionshipView | null;
	/** Whether the clans show the championship tab: from registration until 72 hours after the final. */
	visible: boolean;
	/** When the next registration opens, while none is running. */
	nextRegistrationAt: string;
}

/** How far a clan went in a championship, which sets its prize. */
export type ClanChampionshipPlacement = 'champion' | 'runnerUp' | 'semi' | 'finals' | 'groups';

/** Prize of every member of a clan, by how far the clan went. */
export const CLAN_CHAMPIONSHIP_PRIZES: Readonly<
	Record<ClanChampionshipPlacement, { goldenNapodinos: number; treasureTickets: number }>
> = {
	champion: { goldenNapodinos: 4, treasureTickets: 200 },
	runnerUp: { goldenNapodinos: 3, treasureTickets: 200 },
	semi: { goldenNapodinos: 2, treasureTickets: 200 },
	finals: { goldenNapodinos: 2, treasureTickets: 100 },
	groups: { goldenNapodinos: 1, treasureTickets: 50 }
};

/**
 * Cup of the 1st Clan Championship by how far the clan went, given with the prize of the first
 * championship that ends (the cups are named after it); the groups give none.
 */
export const FIRST_CLAN_CHAMPIONSHIP_CUPS: Readonly<Record<ClanChampionshipPlacement, Reward | null>> = {
	champion: Reward.CH1X1A,
	runnerUp: Reward.CH1X1B,
	semi: Reward.CH1X2B,
	finals: Reward.CH1X3A,
	groups: null
};

export interface ClanChampionshipPlayedMatch {
	round: number;
	leftClanId: number | null;
	rightClanId: number | null;
	winnerClanId: number | null;
}

/**
 * Where each registered clan finished, from the matches of a finished championship. A clan that lost
 * in the final is second, one that lost in the semifinals is a semifinalist, one that lost earlier in
 * the final phases (or went through them without playing) is a finalist; the others stayed in the
 * groups. The rounds after `groupRounds` are the final phases.
 */
export function clanChampionshipPlacements(
	clanIds: readonly number[],
	matches: readonly ClanChampionshipPlayedMatch[],
	groupRounds = CLAN_CHAMPIONSHIP_GROUP_ROUNDS
): Map<number, ClanChampionshipPlacement> {
	const placements = new Map<number, ClanChampionshipPlacement>(clanIds.map(clanId => [clanId, 'groups']));
	const finals = matches.filter(match => match.round > groupRounds);
	const rounds = [...new Set(finals.map(match => match.round))].sort((a, b) => a - b);
	for (const round of rounds) {
		const ties = finals.filter(match => match.round === round);
		const stage = clanChampionshipStage(ties.length);
		for (const match of ties) {
			for (const clanId of [match.leftClanId, match.rightClanId]) {
				if (clanId === null || !placements.has(clanId)) continue;
				if (clanId === match.winnerClanId) {
					placements.set(clanId, stage === 'final' ? 'champion' : 'finals');
				} else {
					placements.set(clanId, stage === 'final' ? 'runnerUp' : stage === 'semi' ? 'semi' : 'finals');
				}
			}
		}
	}
	return placements;
}

/** Whether a championship still shows among the clan tabs: while it runs, and for a while after its final. */
export function isClanChampionshipShown(finishedAt: Date | null, now: Date): boolean {
	return finishedAt === null || now.getTime() < finishedAt.getTime() + CLAN_CHAMPIONSHIP_SHOWN_AFTER_MS;
}

/** The clans on the podium of a finished championship, from its placements. */
export function clanChampionshipPodium(placements: ReadonlyMap<number, ClanChampionshipPlacement>) {
	const of = (placement: ClanChampionshipPlacement) =>
		[...placements].filter(([, value]) => value === placement).map(([clanId]) => clanId);
	return { champion: of('champion')[0] ?? null, runnerUp: of('runnerUp')[0] ?? null, semifinalists: of('semi') };
}

/** The best placement first, so a list can be sorted from the champion down. */
export const CLAN_CHAMPIONSHIP_PLACEMENT_ORDER: readonly ClanChampionshipPlacement[] = [
	'champion',
	'runnerUp',
	'semi',
	'finals',
	'groups'
];

/** A player entering (`joined`) or leaving a clan, from the clan's history. */
export interface ClanMembershipEvent {
	clanId: number;
	userId: string;
	joined: boolean;
	at: Date;
}

/**
 * The clan whose prize each player gets: the last registered clan they belonged to from the start of
 * the championship on. A player who leaves keeps the prize of the clan they left, unless they then join
 * another registered clan, whose prize they get instead. Nobody changes clan during the final phases,
 * so the answer does not move after they begin. `currentMembers` covers the members the history misses.
 */
export function clanChampionshipPrizeClans(
	registered: readonly number[],
	startAt: Date,
	events: readonly ClanMembershipEvent[],
	currentMembers: readonly { userId: string; clanId: number }[]
): Map<string, number> {
	const clans = new Set(registered);
	const memberOf = new Map<string, number>();
	const prizeClan = new Map<string, number>();
	const sorted = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
	let started = false;
	const start = () => {
		started = true;
		for (const [userId, clanId] of memberOf) if (clans.has(clanId)) prizeClan.set(userId, clanId);
	};
	for (const event of sorted) {
		if (!started && event.at > startAt) start();
		if (event.joined) {
			memberOf.set(event.userId, event.clanId);
			if (started && clans.has(event.clanId)) prizeClan.set(event.userId, event.clanId);
		} else if (memberOf.get(event.userId) === event.clanId) {
			memberOf.delete(event.userId);
		}
	}
	if (!started) start();
	for (const { userId, clanId } of currentMembers) {
		if (clans.has(clanId) && !prizeClan.has(userId)) prizeClan.set(userId, clanId);
	}
	return prizeClan;
}
