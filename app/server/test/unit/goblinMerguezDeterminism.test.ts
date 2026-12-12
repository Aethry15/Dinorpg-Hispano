import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { describe, expect, it, vi } from 'vitest';

import { activateEvent } from '../../src/utils/fight/fightMethods.js';
import type { DetailedFight } from '../../src/utils/fight/generateFight.js';
import { initializeMonster } from '../../src/utils/fight/getFighters.js';
import weightedRandom from '../../src/utils/fight/weightedRandom.js';
import { createXorShift32, hashStringToInt, type SeededRandom } from '../../src/utils/prng.js';

type Memory = { existingMonsters: number; renfortApplied: number; wormCalls: number };

const createFight = (rng: SeededRandom, randomValue: number) => {
	const memory: Memory = { existingMonsters: 0, renfortApplied: 0, wormCalls: 0 };
	const fighter = initializeMonster(
		memory,
		null,
		0,
		monsterList[Monster.GOUPIGNON],
		PlaceEnum.ANYWHERE,
		false,
		() => 0.5
	);
	fighter.hp = fighter.startingHp - 10;
	const energyBefore = fighter.energy;
	fighter.items.push(itemList[Item.GOBLIN_MERGUEZ]);
	const defenseBefore = { ...fighter.stats.defense };
	const fight: DetailedFight = {
		rng,
		place: PlaceEnum.ANYWHERE,
		outcome: null,
		steps: [],
		overtimeDamage: 0,
		initialDinozList: [],
		fighters: [fighter],
		protectedFighters: [],
		deads: [],
		time: 0,
		nextStatusTrigger: 0,
		nextCycleTrigger: 0,
		lastFighterId: undefined,
		attackerData: { hasCook: false },
		defenderData: { hasCook: false },
		rules: {
			castleFight: false,
			canUseCapture: true,
			enableStats: false,
			poisonEnabled: true,
			canUseEquipment: true,
			canUsePermanentEquipmentOnly: false
		},
		stats: {} as DetailedFight['stats'],
		cursedWandTargets: []
	};

	vi.spyOn(Math, 'random').mockReturnValue(randomValue);
	const externalRandom = vi.mocked(Math.random);
	activateEvent(fight, itemList[Item.GOBLIN_MERGUEZ]);

	return { healing: fighter.hp - (fighter.startingHp - 10), defenseBefore, energyBefore, externalRandom, fighter };
};

describe('GOBLIN_MERGUEZ deterministic weighted healing', () => {
	it('uses the combat RNG independently of external Math.random', () => {
		const fightRngA = vi.fn(() => 0.123) as SeededRandom;
		const fightRngB = vi.fn(() => 0.123) as SeededRandom;
		const lowExternalRoll = createFight(fightRngA, 0);
		vi.restoreAllMocks();
		const highExternalRoll = createFight(fightRngB, 0.99);
		vi.restoreAllMocks();

		expect(lowExternalRoll.healing).toBe(1);
		expect(highExternalRoll.healing).toBe(1);
		expect(fightRngA).toHaveBeenCalledTimes(1);
		expect(fightRngB).toHaveBeenCalledTimes(1);
		expect(lowExternalRoll.externalRandom).not.toHaveBeenCalled();
		expect(highExternalRoll.externalRandom).not.toHaveBeenCalled();
	});

	it('replays the same seed A-B-A with fresh combat inputs', () => {
		const runSeed = (seed: string, externalRoll: number) =>
			createFight(createXorShift32(hashStringToInt(seed)), externalRoll).healing;

		const resultA1 = runSeed('goblin-merguez-seed-10', 0);
		const resultB = runSeed('goblin-merguez-seed-0', 0.99);
		const resultA2 = runSeed('goblin-merguez-seed-10', 0.5);
		vi.restoreAllMocks();

		expect(resultA1).toBe(resultA2);
		expect(resultA1).not.toBe(resultB);
	});

	it('preserves Goblin Merguez healing range and all six defense penalties', () => {
		const fightRng: SeededRandom = () => 0.5;
		const result = createFight(fightRng, 0.5);
		vi.restoreAllMocks();

		expect(result.healing).toBeGreaterThanOrEqual(1);
		expect(result.healing).toBeLessThanOrEqual(4);
		const elements = Object.values(ElementType).filter((value): value is ElementType => typeof value === 'number');
		for (const element of elements) {
			expect(result.fighter.stats.defense[element]).toBeCloseTo(result.defenseBefore[element] * 0.9);
		}
		expect(result.fighter.itemsUsed).toContain(Item.GOBLIN_MERGUEZ);
		expect(result.fighter.items.some(item => item.itemId === Item.GOBLIN_MERGUEZ)).toBe(false);
		expect(result.fighter.energy).toBe(result.energyBefore);
	});

	it('maps all four weighted ranges to the original 1–4 HP recovery', () => {
		const samples: [number, number][] = [
			[0.1, 1],
			[0.5, 2],
			[0.75, 3],
			[0.95, 4]
		];

		for (const [roll, expectedHealing] of samples) {
			const fightRng = vi.fn(() => roll) as SeededRandom;
			const result = createFight(fightRng, 0.5);
			vi.restoreAllMocks();
			expect(result.healing).toBe(expectedHealing);
			expect(fightRng).toHaveBeenCalledTimes(1);
		}
	});

	it('preserves the weighted selection boundaries when an explicit RNG is supplied', () => {
		const options = [
			{ hp: 0, odds: 10 },
			{ hp: 1, odds: 7 },
			{ hp: 2, odds: 5 },
			{ hp: 3, odds: 3 }
		];
		const samples: [number, number][] = [
			[0, 0],
			[0.399, 0],
			[0.4, 1],
			[0.401, 1],
			[0.679, 1],
			[0.68, 2],
			[0.681, 2],
			[0.879, 2],
			[0.88, 2],
			[0.881, 3],
			[0.999999, 3]
		];

		for (const [roll, expectedHp] of samples) {
			expect(weightedRandom(options, () => roll).hp).toBe(expectedHp);
		}
	});

	it('keeps Math.random as the default for callers without an explicit RNG', () => {
		const options = [
			{ hp: 0, odds: 10 },
			{ hp: 1, odds: 7 },
			{ hp: 2, odds: 5 },
			{ hp: 3, odds: 3 }
		];
		const externalRandom = vi.spyOn(Math, 'random').mockReturnValue(0.95);

		expect(weightedRandom(options).hp).toBe(3);
		expect(externalRandom).toHaveBeenCalledTimes(1);
		vi.restoreAllMocks();
	});

	it('preserves activation probability and priority', () => {
		expect(itemList[Item.GOBLIN_MERGUEZ].probability).toBe(20);
		expect(itemList[Item.GOBLIN_MERGUEZ].priority).toBe(1);
	});
});
