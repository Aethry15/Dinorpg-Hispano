import { describe, expect, it } from 'vitest';

import {
	CLAN_BATTLE_HEIGHT,
	CLAN_BATTLE_MAX_MOVES,
	CLAN_BATTLE_MOVE_INTERVAL_MS,
	CLAN_BATTLE_OBSTACLES,
	CLAN_BATTLE_PLACES,
	CLAN_BATTLE_SCORE_INTERVAL_MS,
	CLAN_BATTLE_WIDTH,
	type ClanBattleReplayEvent,
	type ClanBattleUnit,
	canLeaveClanBattle,
	clanBattleMoves,
	clanBattlePoints,
	clanBattleReplayFrame,
	clanBattleScoreLines,
	dueClanBattleScoreCounts,
	generateClanBattleBoard,
	pickClanBattleEntryCell,
	pickClanBattlePlace,
	resolveClanBattleMove
} from '../../src/models/clan/clanBattle.js';
import { MapZone } from '../../src/models/enums/MapZone.js';
import { placeListv2 } from '../../src/models/place/placeListv2.js';

// mulberry32: neighbouring seeds give unrelated sequences.
function seeded(seed: number) {
	let state = seed;
	return () => {
		let t = (state += 0x6d2b79f5);
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const unit = (id: number, side: 'left' | 'right', x: number, y: number): ClanBattleUnit => ({ id, side, x, y });

describe('clan battle board', () => {
	it('always places the same number of obstacles, never on an entry column, never twice on a cell', () => {
		for (let seed = 1; seed <= 40; seed++) {
			const { obstacles } = generateClanBattleBoard(seeded(seed));
			expect(obstacles).toHaveLength(CLAN_BATTLE_OBSTACLES);
			expect(new Set(obstacles.map(o => `${o.x}:${o.y}`)).size).toBe(CLAN_BATTLE_OBSTACLES);
			expect(obstacles.every(o => o.x >= 1 && o.x <= CLAN_BATTLE_WIDTH - 2)).toBe(true);
			expect(obstacles.every(o => o.y >= 0 && o.y < CLAN_BATTLE_HEIGHT)).toBe(true);
		}
	});

	it('changes the layout from one battle to the next and leaves no free cell walled in', () => {
		const first = generateClanBattleBoard(seeded(7));
		const second = generateClanBattleBoard(seeded(8));
		expect(first.obstacles).not.toEqual(second.obstacles);

		for (const board of [first, second]) {
			const blocked = new Set(board.obstacles.map(o => `${o.x}:${o.y}`));
			const seen = new Set(['0:0']);
			const queue = [{ x: 0, y: 0 }];
			for (let cell = queue.pop(); cell; cell = queue.pop()) {
				for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
					const x = cell.x + dx;
					const y = cell.y + dy;
					const key = `${x}:${y}`;
					if (x < 0 || y < 0 || x >= CLAN_BATTLE_WIDTH || y >= CLAN_BATTLE_HEIGHT) continue;
					if (blocked.has(key) || seen.has(key)) continue;
					seen.add(key);
					queue.push({ x, y });
				}
			}
			expect(seen.size).toBe(CLAN_BATTLE_WIDTH * CLAN_BATTLE_HEIGHT - CLAN_BATTLE_OBSTACLES);
		}
	});

	it('is fought at a place of the main map, not always the same one', () => {
		const places = new Set(Array.from({ length: 60 }, (_, seed) => pickClanBattlePlace(seeded(seed + 1))));
		expect(places.size).toBeGreaterThan(4);
		expect([...places].every(place => CLAN_BATTLE_PLACES.includes(place))).toBe(true);
		expect([...places].every(place => placeListv2[place].map === MapZone.DINOLAND)).toBe(true);
	});

	it('uses both obstacle themes', () => {
		const themes = new Set(Array.from({ length: 30 }, (_, seed) => generateClanBattleBoard(seeded(seed + 1)).theme));
		expect([...themes].sort()).toEqual(['cactus', 'mushroom']);
	});
});

describe('entering and leaving', () => {
	it('enters on a random empty cell of the clan’s own first column', () => {
		const taken = Array.from({ length: CLAN_BATTLE_HEIGHT - 1 }, (_, y) => unit(y, 'left', 0, y));
		expect(pickClanBattleEntryCell('left', taken, seeded(3))).toEqual({ x: 0, y: CLAN_BATTLE_HEIGHT - 1 });
		expect(pickClanBattleEntryCell('right', taken, seeded(3))?.x).toBe(CLAN_BATTLE_WIDTH - 1);

		const rows = new Set(Array.from({ length: 30 }, (_, seed) => pickClanBattleEntryCell('left', [], seeded(seed + 1))?.y));
		expect(rows.size).toBeGreaterThan(5);
	});

	it('cannot enter when the column is full', () => {
		const full = Array.from({ length: CLAN_BATTLE_HEIGHT }, (_, y) => unit(y, 'right', CLAN_BATTLE_WIDTH - 1, y));
		expect(pickClanBattleEntryCell('right', full, seeded(1))).toBeNull();
	});

	it('lets a Dinoz leave only from its own entry column', () => {
		expect(canLeaveClanBattle(unit(1, 'left', 0, 4))).toBe(true);
		expect(canLeaveClanBattle(unit(1, 'left', 1, 4))).toBe(false);
		expect(canLeaveClanBattle(unit(1, 'right', CLAN_BATTLE_WIDTH - 1, 4))).toBe(true);
		expect(canLeaveClanBattle(unit(1, 'right', 0, 4))).toBe(false);
	});
});

describe('moves', () => {
	const start = new Date('2026-12-10T10:00:00Z');
	const after = (ms: number) => new Date(start.getTime() + ms);

	it('gains one move every ten minutes and keeps the time already waited', () => {
		expect(clanBattleMoves(0, start, after(CLAN_BATTLE_MOVE_INTERVAL_MS - 1)).moves).toBe(0);
		const later = clanBattleMoves(1, start, after(2.5 * CLAN_BATTLE_MOVE_INTERVAL_MS));
		expect(later.moves).toBe(3);
		expect(later.since).toEqual(after(2 * CLAN_BATTLE_MOVE_INTERVAL_MS));
	});

	it('stops piling up at the limit', () => {
		const capped = clanBattleMoves(3, start, after(1000 * CLAN_BATTLE_MOVE_INTERVAL_MS));
		expect(capped.moves).toBe(CLAN_BATTLE_MAX_MOVES);
		expect(capped.since).toEqual(after(1000 * CLAN_BATTLE_MOVE_INTERVAL_MS));
	});
});

describe('score lines', () => {
	it('scores the columns reached by each clan’s most advanced Dinoz', () => {
		expect(clanBattleScoreLines([unit(1, 'left', 0, 3), unit(2, 'right', 19, 8)])).toEqual({ left: 1, right: 1 });
		expect(clanBattleScoreLines([unit(1, 'left', 5, 3), unit(2, 'left', 1, 9), unit(3, 'right', 14, 8)])).toEqual({
			left: 6,
			right: 6
		});
	});

	it('scores nothing for a clan with no Dinoz on the board', () => {
		expect(clanBattleScoreLines([])).toEqual({ left: 0, right: 0 });
		expect(clanBattleScoreLines([unit(1, 'right', 12, 0)])).toEqual({ left: 0, right: 8 });
	});

	it('pushes a line back to the first Dinoz the other clan has not reached', () => {
		// Left holds columns 10, 11 and 13; right has broken through to column 11.
		const units = [
			unit(1, 'left', 9, 0),
			unit(2, 'left', 10, 5),
			unit(3, 'left', 12, 7),
			unit(4, 'right', 10, 15),
			unit(5, 'right', 12, 16),
			unit(6, 'right', 13, 9)
		];
		expect(clanBattleScoreLines(units)).toEqual({ left: 10, right: 7 });
	});

	it('falls back to the next Dinoz when the leading one dies', () => {
		const before = [unit(1, 'left', 8, 0), unit(2, 'left', 3, 5), unit(3, 'right', 15, 2)];
		expect(clanBattleScoreLines(before).left).toBe(9);
		expect(clanBattleScoreLines(before.slice(1)).left).toBe(4);
	});

	it('counts once every ten minutes and not past the end of the battle', () => {
		const last = new Date('2026-12-10T10:00:00Z');
		const end = new Date(last.getTime() + 3 * CLAN_BATTLE_SCORE_INTERVAL_MS);
		const at = (ms: number) => new Date(last.getTime() + ms);
		expect(dueClanBattleScoreCounts(last, at(CLAN_BATTLE_SCORE_INTERVAL_MS - 1), end)).toBe(0);
		expect(dueClanBattleScoreCounts(last, at(2 * CLAN_BATTLE_SCORE_INTERVAL_MS + 5), end)).toBe(2);
		expect(dueClanBattleScoreCounts(last, at(50 * CLAN_BATTLE_SCORE_INTERVAL_MS), end)).toBe(3);
	});
});

describe('moving on the board', () => {
	const obstacles = [{ x: 5, y: 5 }];

	it('moves one cell sideways or up and down, never diagonally or further', () => {
		const me = unit(1, 'left', 4, 4);
		expect(resolveClanBattleMove(obstacles, [me], me, { x: 5, y: 4 })).toEqual({ type: 'move', to: { x: 5, y: 4 } });
		expect(resolveClanBattleMove(obstacles, [me], me, { x: 4, y: 3 })).toEqual({ type: 'move', to: { x: 4, y: 3 } });
		expect(resolveClanBattleMove(obstacles, [me], me, { x: 5, y: 5 })).toEqual({ type: 'blocked', reason: 'notAdjacent' });
		expect(resolveClanBattleMove(obstacles, [me], me, { x: 6, y: 4 })).toEqual({ type: 'blocked', reason: 'notAdjacent' });
	});

	it('cannot cross an obstacle, an ally or the edge of the board', () => {
		const me = unit(1, 'left', 5, 4);
		const ally = unit(2, 'left', 6, 4);
		expect(resolveClanBattleMove(obstacles, [me, ally], me, { x: 5, y: 5 })).toEqual({ type: 'blocked', reason: 'obstacle' });
		expect(resolveClanBattleMove(obstacles, [me, ally], me, { x: 6, y: 4 })).toEqual({ type: 'blocked', reason: 'ally' });
		const edge = unit(3, 'left', 0, 0);
		expect(resolveClanBattleMove(obstacles, [edge], edge, { x: -1, y: 0 })).toEqual({ type: 'blocked', reason: 'outside' });
		expect(resolveClanBattleMove(obstacles, [edge], edge, { x: 0, y: -1 })).toEqual({ type: 'blocked', reason: 'outside' });
	});

	it('starts a fight joined by both clans’ Dinoz in the ten cells around the two fighters', () => {
		const me = unit(1, 'left', 8, 8);
		const enemy = unit(2, 'right', 9, 8);
		const units = [
			me,
			enemy,
			unit(3, 'left', 7, 7), // corner of the ring
			unit(4, 'left', 8, 9), // below the attacker
			unit(5, 'right', 10, 9), // corner of the ring
			unit(6, 'right', 9, 7), // above the defender
			unit(7, 'left', 6, 8), // two cells behind: out
			unit(8, 'right', 11, 8), // two cells behind: out
			unit(9, 'right', 9, 10) // two rows below: out
		];
		expect(resolveClanBattleMove([], units, me, enemy)).toEqual({
			type: 'fight',
			target: 2,
			attackers: [1, 3, 4],
			defenders: [2, 5, 6],
			fromBehind: false
		});
	});

	it('counts ten cells around a vertical pair too', () => {
		const me = unit(1, 'right', 4, 4);
		const enemy = unit(2, 'left', 4, 5);
		const ring = [
			unit(3, 'left', 3, 3),
			unit(4, 'left', 5, 6),
			unit(5, 'right', 3, 6),
			unit(6, 'left', 6, 5),
			unit(7, 'left', 4, 7)
		];
		const move = resolveClanBattleMove([], [me, enemy, ...ring], me, enemy);
		expect(move).toMatchObject({ type: 'fight', attackers: [1, 5], defenders: [2, 3, 4], fromBehind: false });
	});

	it('fights one against one when the attack comes from behind', () => {
		// A left-clan Dinoz faces right, so its back is on its left.
		const victim = unit(2, 'left', 9, 8);
		const me = unit(1, 'right', 8, 8);
		const units = [me, victim, unit(3, 'left', 10, 8), unit(4, 'right', 8, 7)];
		expect(resolveClanBattleMove([], units, me, victim)).toEqual({
			type: 'fight',
			target: 2,
			attackers: [1],
			defenders: [2],
			fromBehind: true
		});

		const rightVictim = unit(6, 'right', 9, 8);
		const behind = unit(5, 'left', 10, 8);
		expect(resolveClanBattleMove([], [behind, rightVictim], behind, rightVictim)).toMatchObject({ fromBehind: true });
		const front = unit(7, 'left', 8, 8);
		expect(resolveClanBattleMove([], [front, rightVictim], front, rightVictim)).toMatchObject({ fromBehind: false });
	});
});

describe('championship points', () => {
	it('gives three points for a win, one for a draw and none for a defeat', () => {
		expect(clanBattlePoints(120, 80)).toBe(3);
		expect(clanBattlePoints(80, 80)).toBe(1);
		expect(clanBattlePoints(10, 80)).toBe(0);
	});
});

describe('clanBattleReplayFrame', () => {
	const at = '2026-12-15T01:00:00.000Z';
	const events: ClanBattleReplayEvent[] = [
		{ id: 1, at, type: 'join', unit: 10, side: 'left', x: 0, y: 4 },
		{ id: 2, at, type: 'join', unit: 20, side: 'right', x: 19, y: 4 },
		{ id: 3, at, type: 'move', unit: 10, x: 1, y: 4 },
		{ id: 4, at, type: 'count', counts: 2, left: 2, right: 1 },
		{ id: 5, at, type: 'join', unit: 30, side: 'right', x: 19, y: 5 },
		{
			id: 6,
			at,
			type: 'fight',
			unit: 20,
			target: 10,
			archiveId: 'a',
			attackerWon: true,
			losses: [],
			dead: [10],
			x: 1,
			y: 4
		},
		{ id: 7, at, type: 'leave', unit: 30 },
		{ id: 8, at, type: 'count', counts: 1, left: 0, right: 19 }
	];

	it('starts from an empty board with no points', () => {
		expect(clanBattleReplayFrame(events, 0)).toEqual({ units: [], score: { left: 0, right: 0 }, lines: { left: 0, right: 0 } });
	});

	it('places, moves and scores as the battle went', () => {
		const frame = clanBattleReplayFrame(events, 4);
		expect(frame.units).toEqual([
			{ id: 10, side: 'left', x: 1, y: 4 },
			{ id: 20, side: 'right', x: 19, y: 4 }
		]);
		expect(frame.score).toEqual({ left: 4, right: 2 });
		expect(frame.lines).toEqual({ left: 2, right: 1 });
	});

	it('removes the fallen, advances the winner and takes away those who left', () => {
		const frame = clanBattleReplayFrame(events, events.length);
		expect(frame.units).toEqual([{ id: 20, side: 'right', x: 1, y: 4 }]);
		expect(frame.score).toEqual({ left: 4, right: 21 });
	});
});