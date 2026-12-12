import type { ClanEggRank } from './clanEgg.js';
// Rules of a Clan Championship battle: two clans face each other on a board, each one
// advancing its Dinoz from its own edge. Everything here is pure so that the server, the
// client and the tests agree on the same board.

import { PlaceEnum } from '../enums/PlaceEnum.js';

export const CLAN_BATTLE_WIDTH = 20;
export const CLAN_BATTLE_HEIGHT = 20;
export const CLAN_BATTLE_OBSTACLES = 60;
export const CLAN_BATTLE_DURATION_MS = 24 * 60 * 60 * 1000;
export const CLAN_BATTLE_SCORE_INTERVAL_MS = 10 * 60 * 1000;
export const CLAN_BATTLE_MOVE_INTERVAL_MS = 10 * 60 * 1000;
export const CLAN_BATTLE_ENTRY_MOVES = 3;
// Unused moves pile up, but not without limit: two hours of waiting.
export const CLAN_BATTLE_MAX_MOVES = 12;
export const CLAN_BATTLE_MAX_DINOZ_PER_PLAYER = 3;
export const CLAN_BATTLE_MAX_DINOZ_PER_CLAN = 45;
/** Highest level a Dinoz may have to enter a Clan Championship battle. */
export const CLAN_CHAMPIONSHIP_MAX_DINOZ_LEVEL = 25;
export const CLAN_BATTLE_WIN_POINTS = 3;
export const CLAN_BATTLE_DRAW_POINTS = 1;
export const CLAN_BATTLE_LOSS_POINTS = 0;

// A battle is fought at one of these places of the main map, drawn at random.
export const CLAN_BATTLE_PLACES: readonly PlaceEnum[] = [
	PlaceEnum.DINOVILLE,
	PlaceEnum.UNIVERSITE,
	PlaceEnum.FOUTAINE_DE_JOUVENCE,
	PlaceEnum.PAPY_JOE,
	PlaceEnum.PORT_DE_PRECHE,
	PlaceEnum.PLACE_DU_MARCHE,
	PlaceEnum.COLLINES_ESCARPEES,
	PlaceEnum.FORCEBRUT
];

export type ClanBattleSide = 'left' | 'right';
/** The themes drawn at random for an ordinary battle. */
export const CLAN_BATTLE_THEMES = ['mushroom', 'cactus'] as const;
/** The championship final has a board of its own: a darker field of red war flags and Dinoz skeletons. */
export const CLAN_BATTLE_FINAL_THEME = 'final';
export type ClanBattleTheme = (typeof CLAN_BATTLE_THEMES)[number] | typeof CLAN_BATTLE_FINAL_THEME;

/** `x` is the column, counted from the left clan's edge; `y` is the row. Both start at 0. */
export interface ClanBattleCell {
	x: number;
	y: number;
}

/**
 * `stump` marks the few obstacles drawn as a tree stump instead of the board's theme; on the final's
 * board it marks a Dinoz skeleton instead of a war flag.
 */
export interface ClanBattleObstacle extends ClanBattleCell {
	stump: boolean;
}

export interface ClanBattleBoard {
	theme: ClanBattleTheme;
	obstacles: ClanBattleObstacle[];
}

export interface ClanBattleUnit extends ClanBattleCell {
	id: number;
	side: ClanBattleSide;
}

export type ClanBattleMoveBlock = 'notAdjacent' | 'outside' | 'obstacle' | 'ally';

export type ClanBattleMove =
	| { type: 'blocked'; reason: ClanBattleMoveBlock }
	| { type: 'move'; to: ClanBattleCell }
	| {
			type: 'fight';
			target: number;
			/** The moving Dinoz first, then the allies that join it. */
			attackers: number[];
			/** The attacked Dinoz first, then the allies that join it. */
			defenders: number[];
			fromBehind: boolean;
	  };

const cellKey = (cell: ClanBattleCell) => `${cell.x}:${cell.y}`;
const sameCell = (a: ClanBattleCell, b: ClanBattleCell) => a.x === b.x && a.y === b.y;
const inside = (cell: ClanBattleCell) =>
	cell.x >= 0 && cell.x < CLAN_BATTLE_WIDTH && cell.y >= 0 && cell.y < CLAN_BATTLE_HEIGHT;

export const clanBattleEntryColumn = (side: ClanBattleSide) => (side === 'left' ? 0 : CLAN_BATTLE_WIDTH - 1);

function everyFreeCellIsReachable(blocked: Set<string>): boolean {
	const seen = new Set<string>([cellKey({ x: 0, y: 0 })]);
	const queue: ClanBattleCell[] = [{ x: 0, y: 0 }];
	for (let cell = queue.pop(); cell; cell = queue.pop()) {
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
			const next = { x: cell.x + dx, y: cell.y + dy };
			const key = cellKey(next);
			if (!inside(next) || blocked.has(key) || seen.has(key)) continue;
			seen.add(key);
			queue.push(next);
		}
	}
	return seen.size === CLAN_BATTLE_WIDTH * CLAN_BATTLE_HEIGHT - blocked.size;
}

/**
 * Lays out a board: always the same number of obstacles, at random places. Both entry
 * columns stay clear and no free cell is walled in, so every Dinoz can reach every cell.
 */
export function generateClanBattleBoard(random: () => number, final = false): ClanBattleBoard {
	const theme: ClanBattleTheme = final
		? CLAN_BATTLE_FINAL_THEME
		: (CLAN_BATTLE_THEMES[Math.floor(random() * CLAN_BATTLE_THEMES.length)] ?? CLAN_BATTLE_THEMES[0]);
	// The final mixes its two obstacles more evenly than a stump among mushrooms or cacti.
	const alternate = final ? 0.4 : 0.1;
	const candidates: ClanBattleCell[] = [];
	for (let x = 1; x < CLAN_BATTLE_WIDTH - 1; x++) {
		for (let y = 0; y < CLAN_BATTLE_HEIGHT; y++) candidates.push({ x, y });
	}
	for (;;) {
		const pool = [...candidates];
		const obstacles: ClanBattleObstacle[] = [];
		while (obstacles.length < CLAN_BATTLE_OBSTACLES) {
			const [cell] = pool.splice(Math.floor(random() * pool.length), 1);
			obstacles.push({ ...cell, stump: random() < alternate });
		}
		if (everyFreeCellIsReachable(new Set(obstacles.map(cellKey)))) {
			obstacles.sort((a, b) => a.y - b.y || a.x - b.x);
			return { theme, obstacles };
		}
	}
}

export const pickClanBattlePlace = (random: () => number): PlaceEnum =>
	CLAN_BATTLE_PLACES[Math.floor(random() * CLAN_BATTLE_PLACES.length)] ?? CLAN_BATTLE_PLACES[0];

/** A random empty cell of the clan's entry column, or `null` when the column is full. */
export function pickClanBattleEntryCell(
	side: ClanBattleSide,
	units: readonly ClanBattleCell[],
	random: () => number
): ClanBattleCell | null {
	const x = clanBattleEntryColumn(side);
	const taken = new Set(units.filter(unit => unit.x === x).map(unit => unit.y));
	const free = Array.from({ length: CLAN_BATTLE_HEIGHT }, (_, y) => y).filter(y => !taken.has(y));
	if (free.length === 0) return null;
	return { x, y: free[Math.floor(random() * free.length)] };
}

/** A Dinoz may leave the battle only from its clan's entry column. */
export const canLeaveClanBattle = (unit: ClanBattleUnit) => unit.x === clanBattleEntryColumn(unit.side);

/**
 * Moves a Dinoz holds at `now`: one more for each full interval since `since`, up to the
 * limit. `since` moves forward with the intervals counted, so the time already waited
 * towards the next move is kept.
 */
export function clanBattleMoves(moves: number, since: Date, now: Date): { moves: number; since: Date } {
	if (moves >= CLAN_BATTLE_MAX_MOVES) return { moves: CLAN_BATTLE_MAX_MOVES, since: now };
	const earned = Math.max(0, Math.floor((now.getTime() - since.getTime()) / CLAN_BATTLE_MOVE_INTERVAL_MS));
	const total = Math.min(CLAN_BATTLE_MAX_MOVES, moves + earned);
	if (total >= CLAN_BATTLE_MAX_MOVES) return { moves: total, since: now };
	return { moves: total, since: new Date(since.getTime() + earned * CLAN_BATTLE_MOVE_INTERVAL_MS) };
}

/**
 * Points each clan scores at the next count: how many columns its score line has advanced.
 * The line sits on the clan's most advanced Dinoz that no opposing Dinoz has reached or
 * passed, so a breakthrough pushes the other clan's line back.
 */
export function clanBattleScoreLines(units: readonly ClanBattleUnit[]): Record<ClanBattleSide, number> {
	const left = units.filter(unit => unit.side === 'left').map(unit => unit.x);
	const right = units.filter(unit => unit.side === 'right').map(unit => unit.x);
	const rightFront = Math.min(CLAN_BATTLE_WIDTH, ...right);
	const leftFront = Math.max(-1, ...left);
	return {
		left: Math.max(0, ...left.filter(x => x < rightFront).map(x => x + 1)),
		right: Math.max(0, ...right.filter(x => x > leftFront).map(x => CLAN_BATTLE_WIDTH - x))
	};
}

/** Score counts that fell due between the last one applied and `now`, the battle's end included. */
export function dueClanBattleScoreCounts(lastCountAt: Date, now: Date, endAt: Date): number {
	const until = Math.min(now.getTime(), endAt.getTime());
	return Math.max(0, Math.floor((until - lastCountAt.getTime()) / CLAN_BATTLE_SCORE_INTERVAL_MS));
}

/**
 * What happens when a Dinoz steps onto a neighbouring cell. Stepping onto an opposing
 * Dinoz starts a fight joined by every Dinoz in the ten cells around the two of them;
 * attacked from behind, the defender fights alone against the attacker alone.
 */
export function resolveClanBattleMove(
	obstacles: readonly ClanBattleCell[],
	units: readonly ClanBattleUnit[],
	unit: ClanBattleUnit,
	to: ClanBattleCell
): ClanBattleMove {
	if (Math.abs(to.x - unit.x) + Math.abs(to.y - unit.y) !== 1) return { type: 'blocked', reason: 'notAdjacent' };
	if (!inside(to)) return { type: 'blocked', reason: 'outside' };
	if (obstacles.some(obstacle => sameCell(obstacle, to))) return { type: 'blocked', reason: 'obstacle' };
	const target = units.find(other => sameCell(other, to));
	if (!target) return { type: 'move', to: { x: to.x, y: to.y } };
	if (target.side === unit.side) return { type: 'blocked', reason: 'ally' };

	// A Dinoz faces the opposing edge, so its back is towards its own entry column.
	const fromBehind = target.side === 'left' ? unit.x < target.x : unit.x > target.x;
	if (fromBehind) return { type: 'fight', target: target.id, attackers: [unit.id], defenders: [target.id], fromBehind };

	const minX = Math.min(unit.x, target.x) - 1;
	const maxX = Math.max(unit.x, target.x) + 1;
	const minY = Math.min(unit.y, target.y) - 1;
	const maxY = Math.max(unit.y, target.y) + 1;
	const nearby = units.filter(
		other =>
			other.id !== unit.id &&
			other.id !== target.id &&
			other.x >= minX &&
			other.x <= maxX &&
			other.y >= minY &&
			other.y <= maxY
	);
	return {
		type: 'fight',
		target: target.id,
		attackers: [unit.id, ...nearby.filter(other => other.side === unit.side).map(other => other.id)],
		defenders: [target.id, ...nearby.filter(other => other.side === target.side).map(other => other.id)],
		fromBehind
	};
}

/** Championship points a clan earns for a finished battle. */
export function clanBattlePoints(ownScore: number, opposingScore: number): number {
	if (ownScore > opposingScore) return CLAN_BATTLE_WIN_POINTS;
	return ownScore === opposingScore ? CLAN_BATTLE_DRAW_POINTS : CLAN_BATTLE_LOSS_POINTS;
}

// What the server tells the client about a battle.

export type ClanBattleStatus = 'scheduled' | 'active' | 'finished';

export interface ClanBattleClanView {
	clanId: number;
	name: string;
	score: number;
	/** Points the clan would score at the next count. */
	line: number;
	dinoz: number;
}

export interface ClanBattleDinozView extends ClanBattleUnit {
	dinozId: number;
	name: string;
	display: string;
	level: number;
	life: number;
	maxLife: number;
	/** Rank of the Clan Championship egg it hatched from, if any. */
	clanEggRank?: ClanEggRank;
	userId: string;
	userName: string;
	/** Only for the viewer's own Dinoz. */
	moves?: number;
	nextMoveAt?: string | null;
}

export interface ClanBattleCandidate {
	dinozId: number;
	name: string;
	display: string;
	level: number;
	life: number;
	maxLife: number;
	clanEggRank?: ClanEggRank;
	/** Why this Dinoz cannot enter right now, if it cannot. */
	blocked?: 'dead' | 'fallen' | 'busy' | 'elsewhere' | 'level';
}

/** Life points one Dinoz lost in a fight, and the cell where it stood. */
export interface ClanBattleLoss extends ClanBattleUnit {
	lost: number;
	dead: boolean;
}

export interface ClanBattleFightView {
	id: number;
	archiveId: string;
	at: string;
	x: number;
	y: number;
	attackerSide: ClanBattleSide;
	attackerWon: boolean;
	attacker: string;
	defender: string;
	fighters: number;
	losses: ClanBattleLoss[];
}

export interface ClanBattleView {
	id: number;
	status: ClanBattleStatus;
	width: number;
	height: number;
	placeId: number;
	theme: ClanBattleTheme;
	obstacles: ClanBattleObstacle[];
	left: ClanBattleClanView;
	right: ClanBattleClanView;
	startAt: string;
	endAt: string;
	nextCountAt: string | null;
	serverTime: string;
	dinoz: ClanBattleDinozView[];
	fights: ClanBattleFightView[];
	/** The viewer's part in the battle; `side` is `null` for a spectator. */
	viewer: {
		side: ClanBattleSide | null;
		candidates: ClanBattleCandidate[];
		slotsLeft: number;
		/** Highest level a Dinoz may have to enter, in a championship battle; `null` otherwise. */
		maxLevel: number | null;
		/** Rank of the egg the viewer won when this championship battle ended, if any. */
		egg?: ClanEggRank | null;
	};
}

export interface ClanBattleMoveResponse {
	battle: ClanBattleView;
	/** Set when the move started a fight: the archived fight to show. */
	fightArchiveId?: string;
}

export interface ClanBattleSummary {
	id: number;
	status: ClanBattleStatus;
	placeId: number;
	left: { clanId: number; name: string; score: number };
	right: { clanId: number; name: string; score: number };
	startAt: string;
	endAt: string;
}

// The replay of a battle: every recorded happening, from the first Dinoz sent in to the end.

export type ClanBattleReplayEvent = { id: number; at: string } & (
	| { type: 'join'; unit: number; side: ClanBattleSide; x: number; y: number }
	| { type: 'move'; unit: number; x: number; y: number }
	| { type: 'leave'; unit: number }
	/** Dinoz that lost their last life points away from the board. */
	| { type: 'dead'; units: number[] }
	| {
			type: 'fight';
			unit: number;
			target: number;
			archiveId: string;
			attackerWon: boolean;
			losses: ClanBattleLoss[];
			dead: number[];
			/** Where the attacker ends up when it took the cell it fought for. */
			x?: number;
			y?: number;
	  }
	/** A score count: `counts` intervals, each worth the clans' line points at that moment. */
	| { type: 'count'; counts: number; left: number; right: number }
);

export interface ClanBattleReplayUnit {
	id: number;
	side: ClanBattleSide;
	dinozId: number;
	name: string;
	display: string;
	maxLife: number;
	userName: string;
}

export interface ClanBattleReplay {
	id: number;
	width: number;
	height: number;
	placeId: number;
	theme: ClanBattleTheme;
	obstacles: ClanBattleObstacle[];
	left: { clanId: number; name: string };
	right: { clanId: number; name: string };
	startAt: string;
	endAt: string;
	units: ClanBattleReplayUnit[];
	events: ClanBattleReplayEvent[];
}

export interface ClanBattleReplayFrame {
	units: ClanBattleUnit[];
	score: Record<ClanBattleSide, number>;
	lines: Record<ClanBattleSide, number>;
}

/** The board and the score once the first `step` events of the replay have happened. */
export function clanBattleReplayFrame(events: readonly ClanBattleReplayEvent[], step: number): ClanBattleReplayFrame {
	const units = new Map<number, ClanBattleUnit>();
	const score = { left: 0, right: 0 };
	for (const event of events.slice(0, Math.max(0, step))) {
		switch (event.type) {
			case 'join':
				units.set(event.unit, { id: event.unit, side: event.side, x: event.x, y: event.y });
				break;
			case 'move': {
				const unit = units.get(event.unit);
				if (unit) units.set(unit.id, { ...unit, x: event.x, y: event.y });
				break;
			}
			case 'leave':
				units.delete(event.unit);
				break;
			case 'dead':
				event.units.forEach(id => units.delete(id));
				break;
			case 'fight': {
				event.dead.forEach(id => units.delete(id));
				const unit = units.get(event.unit);
				if (unit && event.x !== undefined && event.y !== undefined) units.set(unit.id, { ...unit, x: event.x, y: event.y });
				break;
			}
			case 'count':
				score.left += event.left * event.counts;
				score.right += event.right * event.counts;
				break;
		}
	}
	const list = [...units.values()];
	return { units: list, score, lines: clanBattleScoreLines(list) };
}