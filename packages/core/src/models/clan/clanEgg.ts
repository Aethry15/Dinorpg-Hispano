import { raceList } from '../dinoz/raceList.js';
import { RaceEnum } from '../enums/Race.js';

/** Ranks of the eggs won in the Clan Championship, from the most common to the rarest. */
export const CLAN_EGG_RANKS = ['F', 'E', 'D', 'C', 'B', 'A', 'S', 'SS', 'SSS'] as const;
export type ClanEggRank = (typeof CLAN_EGG_RANKS)[number];

/** Chance, per player and per battle fought, of winning an egg when the battle ends. */
export const CLAN_EGG_DROP_CHANCE = 0.4;

/** Weight of each rank, out of 1000 (F 34.5 %, E 25 %, D 15 %, C 10 %, B 7 %, A 5 %, S 2 %, SS 1 %, SSS 0.5 %). */
export const CLAN_EGG_RANK_WEIGHTS: Readonly<Record<ClanEggRank, number>> = {
	F: 345,
	E: 250,
	D: 150,
	C: 100,
	B: 70,
	A: 50,
	S: 20,
	SS: 10,
	SSS: 5
};

/** Inventory item of the egg of each rank. */
export const CLAN_EGG_ITEM_IDS: Readonly<Record<ClanEggRank, number>> = {
	F: 150,
	E: 151,
	D: 152,
	C: 153,
	B: 154,
	A: 155,
	S: 156,
	SS: 157,
	SSS: 158
};

/**
 * Extra life points of a Dinoz hatched from a rank egg. They are part of its maximum life for good
 * (a reincarnation keeps them), so the Dinoz also looks a little bigger in fights, which scale it by
 * its maximum life.
 */
export const CLAN_EGG_LIFE_BONUS: Readonly<Record<ClanEggRank, number>> = {
	F: 20,
	E: 20,
	D: 20,
	C: 20,
	B: 30,
	A: 50,
	S: 100,
	SS: 100,
	SSS: 150
};

/**
 * The rank abilities a Dinoz hatched from an egg of each rank has, each named after the rank that
 * brings it: SSS gathers those of SS, A and B. They show in the badge next to its name and among its
 * skills, with the neutral element.
 */
export const CLAN_EGG_RANK_PERKS: Readonly<Record<ClanEggRank, readonly ClanEggRank[]>> = {
	F: ['F'],
	E: ['E'],
	D: ['D'],
	C: ['C'],
	B: ['B'],
	A: ['A'],
	S: ['S'],
	SS: ['SS'],
	SSS: ['SS', 'A', 'B']
};

/** Ranks S and above only hatch demon Dinoz. */
export const CLAN_EGG_DEMON_RANKS: readonly ClanEggRank[] = ['S', 'SS', 'SSS'];

/**
 * Colour palettes of the Dinoz of ranks S and above, three variants each, written at the 14th character
 * of its look (the palette character). No race has more than 4 palettes (0 to 3), so 10 to 18 (A to I)
 * are theirs alone: the game draws them with colours its races never wear (see the client's
 * `clanEggPalettes`). A Dinoz gets one of its rank's three when it hatches.
 */
export const CLAN_EGG_PALETTES: Readonly<Partial<Record<ClanEggRank, readonly string[]>>> = {
	S: ['A', 'B', 'C'],
	SS: ['D', 'E', 'F'],
	SSS: ['G', 'H', 'I']
};
/** Index of the palette character in a Dinoz's look. */
export const DINOZ_LOOK_PALETTE_INDEX = 13;

/**
 * The look of a Dinoz of this rank: from S up, one of its rank's palettes, drawn with `random` (a number
 * in [0, 1)); unchanged below.
 */
export function clanEggLook(rank: unknown, look: string, random: () => number = Math.random): string {
	const palettes = isClanEggRank(rank) ? CLAN_EGG_PALETTES[rank] : undefined;
	if (!palettes || look.length <= DINOZ_LOOK_PALETTE_INDEX) return look;
	const palette = palettes[Math.min(palettes.length - 1, Math.floor(random() * palettes.length))];
	return look.slice(0, DINOZ_LOOK_PALETTE_INDEX) + palette + look.slice(DINOZ_LOOK_PALETTE_INDEX + 1);
}

export function isClanEggRank(value: unknown): value is ClanEggRank {
	return typeof value === 'string' && (CLAN_EGG_RANKS as readonly string[]).includes(value);
}

/** Extra life of a Dinoz from the rank of its egg; 0 for a Dinoz without a rank. */
export function clanEggLifeBonus(rank: unknown): number {
	return isClanEggRank(rank) ? CLAN_EGG_LIFE_BONUS[rank] : 0;
}

/** Draws the rank of a new egg; `random` returns a number in [0, 1). */
export function drawClanEggRank(random: () => number = Math.random): ClanEggRank {
	const total = CLAN_EGG_RANKS.reduce((sum, rank) => sum + CLAN_EGG_RANK_WEIGHTS[rank], 0);
	let roll = Math.floor(random() * total);
	for (const rank of CLAN_EGG_RANKS) {
		roll -= CLAN_EGG_RANK_WEIGHTS[rank];
		if (roll < 0) return rank;
	}
	return 'F';
}

/** Rolls the 40 % chance of winning an egg at the end of a battle; null when nothing drops. */
export function rollClanEggDrop(random: () => number = Math.random): ClanEggRank | null {
	return random() < CLAN_EGG_DROP_CHANCE ? drawClanEggRank(random) : null;
}

/** Races an egg of this rank can hatch: the normal races up to A, only demon races from S. */
export function clanEggRaces(rank: ClanEggRank): RaceEnum[] {
	const demon = CLAN_EGG_DEMON_RANKS.includes(rank);
	return Object.values(raceList)
		.filter(race => race.isDemon === demon)
		.map(race => race.raceId);
}

/** Draws the race hatched from an egg of this rank, every allowed race being equally likely. */
export function drawClanEggRace(rank: ClanEggRank, random: () => number = Math.random): RaceEnum {
	const races = clanEggRaces(rank);
	return races[Math.min(races.length - 1, Math.floor(random() * races.length))];
}

/*
 * What a Dinoz gains in every fight from the rank of the egg it hatched from. The once-per-war gains
 * are once per fight, and once per war in clan battles, which keep track of what was spent.
 *
 *   F   each hit it takes deals 1 less damage
 *   E   every heal it receives is 20 % stronger
 *   D   15 % chance that its basic attack also hits every other opponent (counters too, not the
 *       extra blows of a multi-hit)
 *   C   15 % chance, on each hit that lands, to steal 20 % of the damage: 15 % heals
 *       itself, the other 5 % is shared among its living teammates
 *   B   during its first 4 turns it cannot lose turns, be poisoned, slowed or drained of energy
 *   A   once per war (once per fight elsewhere), on reaching 0 HP it comes back with half its life, at most 150 HP
 *   S   15 % chance, on each hit that lands, to immobilize a random opposing Dinoz for 3
 *       turns (2 if that Dinoz is guarded like rank B)
 *   SS  once per war (once per fight elsewhere), on falling to half its life 5 korgons arrive: each one takes a hit aimed at
 *       it, and it heals 5 % of that hit
 *   SSS the gains of SS, A and B together
 */
export const CLAN_EGG_ARMOR = 1;
export const CLAN_EGG_HEAL_BONUS = 0.2;
export const CLAN_EGG_SPLASH_CHANCE = 0.15;
export const CLAN_EGG_LIFE_STEAL_CHANCE = 0.15;
export const CLAN_EGG_LIFE_STEAL_SELF = 0.15;
export const CLAN_EGG_LIFE_STEAL_ALLIES = 0.05;
export const CLAN_EGG_GUARD_TURNS = 4;
export const CLAN_EGG_IMMOBILIZE_CHANCE = 0.15;
export const CLAN_EGG_IMMOBILIZE_TURNS = 3;
export const CLAN_EGG_IMMOBILIZE_GUARDED_TURNS = 2;
export const CLAN_EGG_REVIVE_SHARE = 0.5;
export const CLAN_EGG_REVIVE_MAX = 150;
export const CLAN_EGG_SHIELD_THRESHOLD = 0.5;
export const CLAN_EGG_SHIELD_KORGONS = 5;
export const CLAN_EGG_SHIELD_HEAL = 0.05;

/** The once-per-war gains a Dinoz has already spent in the current war. */
export interface ClanEggWarUse {
	revive: boolean;
	shield: boolean;
}

/** The gains of a Dinoz in one fight, plus what it has spent of them during that fight. */
export interface ClanEggFightPerks {
	rank: ClanEggRank;
	armor: number;
	healBonus: number;
	splashChance: number;
	lifeStealChance: number;
	guardTurns: number;
	immobilizeChance: number;
	/** Can still come back once from 0 HP (A, SSS) in this war. */
	canRevive: boolean;
	/** Can still call the korgon shield (SS, SSS) in this war. */
	canShield: boolean;
	/** Turns it has played in this fight, for the guard of rank B. */
	turnsPlayed: number;
	revived: boolean;
	shielded: boolean;
}

export function clanEggFightPerks(rank: ClanEggRank, used: ClanEggWarUse = { revive: false, shield: false }) {
	const has = (...ranks: ClanEggRank[]) => ranks.includes(rank);
	const perks: ClanEggFightPerks = {
		rank,
		armor: has('F') ? CLAN_EGG_ARMOR : 0,
		healBonus: has('E') ? CLAN_EGG_HEAL_BONUS : 0,
		splashChance: has('D') ? CLAN_EGG_SPLASH_CHANCE : 0,
		lifeStealChance: has('C') ? CLAN_EGG_LIFE_STEAL_CHANCE : 0,
		guardTurns: has('B', 'SSS') ? CLAN_EGG_GUARD_TURNS : 0,
		immobilizeChance: has('S') ? CLAN_EGG_IMMOBILIZE_CHANCE : 0,
		canRevive: has('A', 'SSS') && !used.revive,
		canShield: has('SS', 'SSS') && !used.shield,
		turnsPlayed: 0,
		revived: false,
		shielded: false
	};
	return perks;
}

/** Whether the guard of rank B still protects this Dinoz. */
export function isClanEggGuarded(perks: ClanEggFightPerks | undefined) {
	return !!perks && perks.turnsPlayed < perks.guardTurns;
}

/** Turns an immobilizing hit takes from a Dinoz, after its own guard. */
export function clanEggImmobilizeTurns(target: ClanEggFightPerks | undefined) {
	if (isClanEggGuarded(target)) return 0;
	return target && target.guardTurns > 0 ? CLAN_EGG_IMMOBILIZE_GUARDED_TURNS : CLAN_EGG_IMMOBILIZE_TURNS;
}

/** Life a Dinoz of rank A (or SSS) comes back with. */
export function clanEggReviveHp(maxHp: number) {
	return Math.max(1, Math.min(CLAN_EGG_REVIVE_MAX, Math.round(maxHp * CLAN_EGG_REVIVE_SHARE)));
}
