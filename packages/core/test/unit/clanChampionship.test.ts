import { describe, expect, it } from 'vitest';
import { Reward, rewardList } from '../../src/models/rewards/rewardList.js';
import {
	clanChampionshipBracket,
	FIRST_CLAN_CHAMPIONSHIP_CUPS,
	clanChampionshipPlacements,
	clanChampionshipPodium,
	clanChampionshipPrizeClans,
	isClanChampionshipShown,
	clanChampionshipPoints,
	clanChampionshipStage,
	drawClanChampionshipRound,
	nextClanChampionshipRoundStart,
	nextClanChampionshipTies,
	nextClanChampionshipWindow,
	openClanChampionshipWindow,
	rankClanChampionship
} from '../../src/models/clan/clanChampionship.js';

function mulberry32(seed: number) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const standing = (clanId: number, points: number, scoreFor = 0, scoreAgainst = 0) => ({
	clanId,
	points,
	wins: 0,
	draws: 0,
	losses: 0,
	byes: 0,
	scoreFor,
	scoreAgainst
});

describe('clan championship calendar', () => {
	it('opens registration on the 12th at midnight and starts on the 15th at 8 pm, UTC', () => {
		const window = openClanChampionshipWindow(new Date('2026-12-12T00:00:00Z'));
		expect(window?.registrationAt.toISOString()).toBe('2026-12-12T00:00:00.000Z');
		expect(window?.registrationEndAt.toISOString()).toBe('2026-12-15T00:00:00.000Z');
		expect(window?.startAt.toISOString()).toBe('2026-12-15T20:00:00.000Z');
	});

	it('has no open championship before the 12th or once it has started', () => {
		expect(openClanChampionshipWindow(new Date('2026-12-11T23:59:59Z'))).toBeNull();
		expect(openClanChampionshipWindow(new Date('2026-12-15T19:59:59Z'))).not.toBeNull();
		expect(openClanChampionshipWindow(new Date('2026-12-15T20:00:00Z'))).toBeNull();
	});

	it('is held every two months', () => {
		expect(openClanChampionshipWindow(new Date('2027-01-13T12:00:00Z'))).toBeNull();
		expect(openClanChampionshipWindow(new Date('2027-02-13T12:00:00Z'))).not.toBeNull();
		expect(nextClanChampionshipWindow(new Date('2026-12-20T00:00:00Z')).registrationAt.toISOString()).toBe(
			'2027-02-12T00:00:00.000Z'
		);
		expect(nextClanChampionshipWindow(new Date('2026-12-01T00:00:00Z')).registrationAt.toISOString()).toBe(
			'2026-12-12T00:00:00.000Z'
		);
	});
});

describe('clan championship group phase', () => {
	it('gives 3 points for a win, 1 for a draw and none for a defeat', () => {
		expect(clanChampionshipPoints(10, 4)).toBe(3);
		expect(clanChampionshipPoints(4, 4)).toBe(1);
		expect(clanChampionshipPoints(4, 10)).toBe(0);
	});

	it('pairs every clan once and leaves one out when they are odd', () => {
		const random = mulberry32(7);
		const even = drawClanChampionshipRound([1, 2, 3, 4, 5, 6], [], [], random);
		expect(even.bye).toBeNull();
		expect(even.pairs.flat().sort()).toEqual([1, 2, 3, 4, 5, 6]);

		const odd = drawClanChampionshipRound([1, 2, 3, 4, 5], [], [], random);
		expect(odd.pairs).toHaveLength(2);
		expect([...odd.pairs.flat(), odd.bye].sort()).toEqual([1, 2, 3, 4, 5]);
	});

	it('avoids a rival already met and a second bye while it can', () => {
		const random = mulberry32(21);
		for (let i = 0; i < 30; i++) {
			const draw = drawClanChampionshipRound([1, 2, 3, 4, 5], [[1, 2], [3, 4]], [5], random);
			expect(draw.bye).not.toBe(5);
			for (const [a, b] of draw.pairs) {
				expect([a, b].sort()).not.toEqual([1, 2]);
				expect([a, b].sort()).not.toEqual([3, 4]);
			}
		}
	});

	it('still draws a round when every pairing has been played', () => {
		const draw = drawClanChampionshipRound([1, 2], [[1, 2]], [], mulberry32(3));
		expect(draw.pairs).toHaveLength(1);
	});

	it('ranks by points, then board point difference, then board points scored', () => {
		const ranked = rankClanChampionship([
			standing(1, 6, 20, 10),
			standing(2, 9, 5, 5),
			standing(3, 6, 30, 10),
			standing(4, 6, 40, 20)
		]);
		expect(ranked.map(row => row.clanId)).toEqual([2, 4, 3, 1]);
	});
});

describe('clan championship finals', () => {
	it('sets the first against the last among the best eight', () => {
		expect(clanChampionshipBracket([11, 12, 13, 14, 15, 16, 17, 18, 19, 20])).toEqual([
			[11, 18],
			[14, 15],
			[12, 17],
			[13, 16]
		]);
	});

	it('lets the best clans pass when fewer than eight take part', () => {
		expect(clanChampionshipBracket([1, 2, 3, 4, 5])).toEqual([
			[1, null],
			[4, 5],
			[2, null],
			[3, null]
		]);
		expect(clanChampionshipBracket([1, 2, 3, 4])).toEqual([
			[1, 4],
			[2, 3]
		]);
		expect(clanChampionshipBracket([1, 2, 3])).toEqual([
			[1, null],
			[2, 3]
		]);
		expect(clanChampionshipBracket([1, 2])).toEqual([[1, 2]]);
		expect(clanChampionshipBracket([1])).toEqual([]);
	});

	it('pairs the winners of neighbouring ties and names the rounds', () => {
		expect(nextClanChampionshipTies([1, 5, 2, 3])).toEqual([
			[1, 5],
			[2, 3]
		]);
		expect(clanChampionshipStage(4)).toBe('quarter');
		expect(clanChampionshipStage(2)).toBe('semi');
		expect(clanChampionshipStage(1)).toBe('final');
	});
});

describe('nextClanChampionshipRoundStart', () => {
	const day = 24 * 60 * 60 * 1000;
	it('waits a full day after the last battle of the round ended', () => {
		const end = new Date('2027-02-17T01:00:00.000Z');
		const now = new Date(end.getTime() + 5 * 60 * 1000);
		expect(nextClanChampionshipRoundStart(end, now).getTime()).toBe(end.getTime() + day);
	});

	it('never starts in the past when the round was closed late', () => {
		const end = new Date('2027-02-17T01:00:00.000Z');
		const now = new Date(end.getTime() + 3 * day);
		expect(nextClanChampionshipRoundStart(end, now)).toEqual(now);
	});

	it('counts the rest from now when the round had no battle', () => {
		const now = new Date('2027-02-17T01:00:00.000Z');
		expect(nextClanChampionshipRoundStart(null, now).getTime()).toBe(now.getTime() + day);
	});
});
describe('clanChampionshipPlacements', () => {
	const tie = (round: number, left: number | null, right: number | null, winner: number | null) => ({
		round,
		leftClanId: left,
		rightClanId: right,
		winnerClanId: winner
	});
	// Ten clans: 1 to 8 reach the final phases, 9 and 10 stay in the groups.
	const clans = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
	const groups = [tie(1, 1, 9, 1), tie(2, 10, 2, 10), tie(3, 3, 4, null), tie(4, 9, 10, 9)];

	it('places every clan by the round where it fell', () => {
		const finals = [
			tie(5, 1, 8, 1),
			tie(5, 4, 5, 5),
			tie(5, 2, 7, 7),
			tie(5, 3, 6, 3),
			tie(6, 1, 5, 1),
			tie(6, 7, 3, 3),
			tie(7, 1, 3, 3)
		];
		const placements = clanChampionshipPlacements(clans, [...groups, ...finals]);
		expect(placements.get(3)).toBe('champion');
		expect(placements.get(1)).toBe('runnerUp');
		expect(placements.get(5)).toBe('semi');
		expect(placements.get(7)).toBe('semi');
		for (const clanId of [2, 4, 6, 8]) expect(placements.get(clanId)).toBe('finals');
		expect(placements.get(9)).toBe('groups');
		expect(placements.get(10)).toBe('groups');
	});

	it('counts a free pass of the final phases as reaching them', () => {
		// Three finalists: clan 1 goes straight to the final.
		const finals = [tie(5, 1, null, 1), tie(5, 2, 3, 2), tie(6, 1, 2, 2)];
		const placements = clanChampionshipPlacements([1, 2, 3, 4], [...finals]);
		expect(placements.get(2)).toBe('champion');
		expect(placements.get(1)).toBe('runnerUp');
		expect(placements.get(3)).toBe('semi');
		expect(placements.get(4)).toBe('groups');
	});
});

describe('clanChampionshipPrizeClans', () => {
	const start = new Date('2026-12-16T01:00:00Z');
	const at = (hours: number) => new Date(start.getTime() + hours * 3600_000);
	const join = (userId: string, clanId: number, hours: number) => ({ userId, clanId, joined: true, at: at(hours) });
	const leave = (userId: string, clanId: number, hours: number) => ({ userId, clanId, joined: false, at: at(hours) });

	it('pays the clan a player belonged to when the championship began, even after leaving it', () => {
		const prize = clanChampionshipPrizeClans([1, 2], start, [join('ana', 1, -100), leave('ana', 1, 30)], []);
		expect(prize.get('ana')).toBe(1);
	});

	it('pays the last registered clan a player joined during the groups', () => {
		const events = [join('ana', 1, -100), leave('ana', 1, 30), join('ana', 2, 40)];
		expect(clanChampionshipPrizeClans([1, 2], start, events, []).get('ana')).toBe(2);
	});

	it('keeps the registered clan when the player then joins a clan outside the championship', () => {
		const events = [join('ana', 1, -100), leave('ana', 1, 30), join('ana', 9, 40)];
		expect(clanChampionshipPrizeClans([1, 2], start, events, []).get('ana')).toBe(1);
	});

	it('pays nothing to a player who left before the championship began', () => {
		const events = [join('ana', 1, -100), leave('ana', 1, -10)];
		expect(clanChampionshipPrizeClans([1, 2], start, events, []).has('ana')).toBe(false);
	});

	it('pays a player with no clan who joins a registered clan during the groups', () => {
		expect(clanChampionshipPrizeClans([1, 2], start, [join('ana', 2, 20)], []).get('ana')).toBe(2);
	});

	it('falls back on the current members the history misses', () => {
		const prize = clanChampionshipPrizeClans([1], start, [], [{ userId: 'leo', clanId: 1 }, { userId: 'max', clanId: 7 }]);
		expect(prize.get('leo')).toBe(1);
		expect(prize.has('max')).toBe(false);
	});
});

describe('championship podium and visibility', () => {
	it('names the champion, the runner-up and the semifinalists', () => {
		const placements = new Map([
			[1, 'champion' as const],
			[2, 'runnerUp' as const],
			[3, 'semi' as const],
			[4, 'semi' as const],
			[5, 'finals' as const]
		]);
		expect(clanChampionshipPodium(placements)).toEqual({ champion: 1, runnerUp: 2, semifinalists: [3, 4] });
	});

	it('shows the championship until 72 hours after the final', () => {
		const end = new Date('2026-12-30T00:00:00Z');
		expect(isClanChampionshipShown(null, end)).toBe(true);
		expect(isClanChampionshipShown(end, new Date('2027-01-01T23:59:00Z'))).toBe(true);
		expect(isClanChampionshipShown(end, new Date('2027-01-02T00:00:00Z'))).toBe(false);
	});
});

describe('cups of the 1st Clan Championship', () => {
	it('gives each placement of the final phases its cup, and none to the groups', () => {
		expect(FIRST_CLAN_CHAMPIONSHIP_CUPS).toEqual({
			champion: Reward.CH1X1A,
			runnerUp: Reward.CH1X1B,
			semi: Reward.CH1X2B,
			finals: Reward.CH1X3A,
			groups: null
		});
	});

	it('shows every cup among the epic rewards, under the name of its picture', () => {
		for (const cup of Object.values(FIRST_CLAN_CHAMPIONSHIP_CUPS)) {
			if (cup === null) continue;
			expect(rewardList[cup].displayed).toBe(true);
		}
		expect(rewardList[Reward.CH1X3A].name).toBe('ch1x3a');
	});
});
