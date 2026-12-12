import { describe, expect, it } from 'vitest';

import {
	generateMonislGoldAllocation,
	type MonislGoldRandomInt
} from '../../../src/Dungeon/Service/monislDungeonGold.service.js';
import { MtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonArchive.service.js';

const archive = new MtDungeonArchive();
const scenarios = [
	{ id: 'mbegin', min: 20_000, max: 30_000, count: 4, weightSum: 381 },
	{ id: 'mquetz', min: 50_000, max: 70_000, count: 9, weightSum: 712 },
	{ id: 'mcuzco', min: 280_000, max: 320_000, count: 38, weightSum: 2780 }
];

function originalDeposits(id: string) {
	return archive.definition(id).stages.flatMap((_, stage) => {
		const mapId = id + '_' + stage;
		return archive
			.configuration(mapId)
			.map.levels.flatMap(({ rooms }, level) =>
				rooms
					.flatMap(({ item }) =>
						item?.kind === 'IGold' ? [{ mapId, level, x: item.x, y: item.y, weight: item.value }] : []
					)
					.sort((a, b) => a.x - b.x || a.y - b.y)
			);
	});
}

function patchedArchive(change: (cfg: ReturnType<MtDungeonArchive['configuration']>) => void) {
	return {
		definition: (id: string) => archive.definition(id),
		configuration(mapId: string) {
			const configuration = structuredClone(archive.configuration(mapId));
			change(configuration);
			return configuration;
		}
	};
}

function seededRandom(seed: number): MonislGoldRandomInt {
	let state = seed;
	return (min, max) => {
		state = (Math.imul(1664525, state) + 1013904223) >>> 0;
		return min + (state % (max - min));
	};
}

describe('J7.3-B Island dungeon gold allocation', () => {
	it.each(scenarios)('uses the exact original IGold inventory for $id', ({ id, count, weightSum }) => {
		const original = originalDeposits(id);
		const allocation = generateMonislGoldAllocation(id, min => min);
		expect(original).toHaveLength(count);
		expect(original.reduce((sum, { weight }) => sum + weight, 0)).toBe(weightSum);
		expect(allocation.deposits.map(({ amount: _amount, ...deposit }) => deposit)).toEqual(
			original.map(({ weight: _weight, ...deposit }) => deposit)
		);
		expect(new Set(allocation.deposits.map(({ mapId, level, x, y }) => [mapId, level, x, y].join(':'))).size).toBe(
			count
		);
		expect(allocation.algorithmVersion).toBe(1);
		expect(allocation.definitionHash).toMatch(/^[0-9a-f]{64}$/);
	});

	it.each(scenarios)(
		'includes both total limits for $id and uses the final tile for the remainder',
		({ id, min, max }) => {
			const original = originalDeposits(id);
			const weightSum = original.reduce((sum, { weight }) => sum + weight, 0);
			for (const [totalGold, random] of [
				[min, (from: number) => from],
				[max, (_from: number, to: number) => to - 1]
			] as const) {
				const allocation = generateMonislGoldAllocation(id, random);
				const expected = original.slice(0, -1).map(({ weight }) => Math.floor((totalGold * weight) / weightSum));
				expect(allocation.totalGold).toBe(totalGold);
				expect(allocation.deposits.map(({ amount }) => amount)).toEqual([
					...expected,
					totalGold - expected.reduce((sum, amount) => sum + amount, 0)
				]);
			}
		}
	);

	it('draws independently for each weight and normalizes both ±20% extremes in one allocation', () => {
		const id = 'mbegin';
		const calls: number[][] = [];
		const result = generateMonislGoldAllocation(id, (min, max) => {
			calls.push([min, max]);
			return calls.length % 2 === 1 ? min : max - 1;
		});
		expect(calls).toEqual([
			[20000, 30001],
			[8000, 12001],
			[8000, 12001],
			[8000, 12001],
			[8000, 12001]
		]);
		const adjusted = originalDeposits(id).map(({ weight }, i) => weight * (i % 2 === 0 ? 120 : 80));
		const sum = adjusted.reduce((a, b) => a + b, 0);
		const first = adjusted.slice(0, -1).map(weight => Math.floor((weight * 20000) / sum));
		expect(result.deposits.map(d => d.amount)).toEqual([...first, 20000 - first.reduce((a, b) => a + b, 0)]);
	});

	it('preserves order and hash with shuffled rooms and changes the hash when a historical weight changes', () => {
		const id = 'mcuzco';
		const shuffle = patchedArchive(({ map }) => map.levels.forEach(level => level.rooms.reverse()));
		const changed = patchedArchive(({ map, mapId }) => {
			if (mapId !== 'mcuzco_0') return;
			const item = map.levels[0]!.rooms.find(room => room.item?.kind === 'IGold')!.item!;
			item.value++;
		});
		const a = generateMonislGoldAllocation(id, seededRandom(123));
		const b = generateMonislGoldAllocation(id, seededRandom(456));
		expect(b.definitionHash).toBe(a.definitionHash);
		expect(b.deposits).not.toEqual(a.deposits);
		expect(generateMonislGoldAllocation(id, seededRandom(123), shuffle)).toEqual(a);
		expect(generateMonislGoldAllocation(id, seededRandom(123), changed).definitionHash).not.toBe(a.definitionHash);
	});

	it.each([0, -1, 256, 2.5, Number.NaN])('rejects the invalid original weight %s before drawing', weight => {
		const broken = patchedArchive(({ map }) => {
			map.levels[0]!.rooms.find(room => room.item?.kind === 'IGold')!.item!.value = weight;
		});
		expect(() =>
			generateMonislGoldAllocation(
				'mbegin',
				() => {
					throw new Error('unexpected draw');
				},
				broken
			)
		).toThrow('invalid-definition');
	});

	it('rejects duplicate tiles, invalid coordinates or levels, and mismatched and non-Island map identities', () => {
		const cases = [
			patchedArchive(({ map }) => {
				const floor = map.levels[0]!;
				floor.rooms.push(floor.rooms.find(room => room.item?.kind === 'IGold')!);
			}),
			patchedArchive(({ map }) => {
				map.levels[0]!.rooms.find(room => room.item?.kind === 'IGold')!.item!.x = map.width;
			}),
			patchedArchive(({ map }) => {
				map.levels = [];
			}),
			patchedArchive(cfg => {
				cfg.mapId = 'mquetz_0';
			})
		];
		for (const invalid of cases) {
			expect(() => generateMonislGoldAllocation('mbegin', min => min, invalid)).toThrow('invalid-definition');
		}
		expect(() => generateMonislGoldAllocation('katak', min => min)).toThrow('invalid-definition');
	});

	it('rejects an out-of-range, fractional or nonfinite RNG implementation', () => {
		for (const random of [(min: number) => min - 1, (_: number, max: number) => max, () => 20000.5, () => Infinity]) {
			expect(() => generateMonislGoldAllocation('mbegin', random)).toThrow('invalid-random-value');
		}
		expect(() => generateMonislGoldAllocation('mbegin', min => (min === 8000 ? 12001 : min))).toThrow(
			'invalid-random-value'
		);
	});

	it.each(scenarios)(
		'conserves $id totals and positive amounts over 2,048 seeded allocations',
		({ id, min, max, count }) => {
			for (let seed = 0; seed < 2048; seed++) {
				const { totalGold, deposits } = generateMonislGoldAllocation(id, seededRandom(seed));
				expect(totalGold >= min && totalGold <= max).toBe(true);
				expect(deposits).toHaveLength(count);
				expect(deposits.every(({ amount }) => Number.isInteger(amount) && amount > 0)).toBe(true);
				expect(deposits.reduce((sum, { amount }) => sum + amount, 0)).toBe(totalGold);
			}
		}
	);
});
