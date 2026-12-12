import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';

import weightedRandom from '../../utils/fight/weightedRandom.js';

type Entry = { monster: MonsterFiche; odds: number };
const isPiglou = (monster: MonsterFiche) => monster.events?.includes(GameEvent.CHRISTMAS) ?? false;

export function boostChristmasEncounter(
	entries: Entry[],
	levelBudget: number,
	levelStep: number,
	original: readonly MonsterFiche[],
	drawOriginal: () => MonsterFiche[],
	rng: () => number = Math.random
): readonly MonsterFiche[] {
	if (original.some(isPiglou) || !entries.some(({ monster }) => isPiglou(monster))) return original;
	const totalWeight = entries.reduce((total, entry) => total + entry.odds, 0);
	const memo = new Map<number, number>();
	function probability(remaining: number): number {
		if (remaining <= 0) return 0;
		const known = memo.get(remaining);
		if (known !== undefined) return known;
		let result = 0;
		for (const { monster, odds } of entries) {
			if (isPiglou(monster)) result += odds / totalWeight;
			else if (!monster.special) {
				const groups = monster.groups ?? [{ quantity: 0, odds: 1 }];
				const groupWeight = groups.reduce((sum, group) => sum + group.odds, 0);
				for (const group of groups) {
					result +=
						(odds / totalWeight) *
						(group.odds / groupWeight) *
						probability(remaining - monster.level * (1 + group.quantity) - levelStep);
				}
			}
		}
		memo.set(remaining, result);
		return result;
	}
	const baseline = probability(levelBudget);
	if (baseline <= 0 || baseline >= 1) return original;
	const target = Math.min(1, 1.5 * baseline);
	if (rng() >= (target - baseline) / (1 - baseline)) return original;

	// Choose from the original encounter distribution conditioned on reaching a Piglou.
	// Weighting reachable branches avoids an unbounded number of repeated full draws.
	const result: MonsterFiche[] = [];
	let remaining = levelBudget;
	while (remaining > 0) {
		const choices = entries.flatMap<Entry & { group?: number }>(({ monster, odds }) => {
			if (isPiglou(monster)) return [{ monster, group: undefined, odds }];
			if (monster.special) return [];
			const groups = monster.groups ?? [{ quantity: 0, odds: 1 }];
			const total = groups.reduce((sum, group) => sum + group.odds, 0);
			return groups
				.map(group => ({
					monster,
					group: group.quantity,
					odds:
						((odds * group.odds) / total) * probability(remaining - monster.level * (1 + group.quantity) - levelStep)
				}))
				.filter(choice => choice.odds > 0);
		});
		const chosen = weightedRandom(choices, rng);
		const group = chosen.group ?? (chosen.monster.groups ? weightedRandom(chosen.monster.groups, rng).quantity : 0);
		let count = 1 + group;
		if (chosen.monster.level > 0) count = Math.min(count, Math.ceil(remaining / chosen.monster.level));
		for (let i = 0; i < count; i++) result.push(chosen.monster);
		remaining -= count * chosen.monster.level + levelStep;
		if (isPiglou(chosen.monster)) {
			if (!chosen.monster.special && remaining > 0)
				result.push(...drawOriginalSuffix(entries, remaining, levelStep, rng));
			return result;
		}
	}
	return drawOriginal();
}

function drawOriginalSuffix(entries: Entry[], remaining: number, step: number, rng: () => number): MonsterFiche[] {
	const monsters: MonsterFiche[] = [];
	while (remaining > 0) {
		const { monster } = weightedRandom(entries, rng);
		const group = monster.groups ? weightedRandom(monster.groups, rng).quantity : 0;
		for (let i = 0; i <= group && remaining > 0; i++) {
			monsters.push(monster);
			remaining -= monster.level;
		}
		if (monster.special) break;
		remaining -= step;
	}
	return monsters;
}
