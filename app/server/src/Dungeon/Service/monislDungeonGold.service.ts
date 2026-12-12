import { createHash, randomInt } from 'node:crypto';

import type { Prisma } from '../../../../prisma/index.js';
import { MtDungeonArchive } from './mtDungeonArchive.service.js';

const goldSpecifications = {
	mbegin: {
		range: [20_000, 30_000],
		previousRange: [40_000, 60_000],
		previousHash: '3689e5617b4e95ae76f1fa85d86eee09eb375351ba6049f33256487e46fb28de'
	},
	mquetz: {
		range: [50_000, 70_000],
		previousRange: [110_000, 180_000],
		previousHash: '24b9c7d46312f5c8df4b12491e31fa5b3a3e57922968bae75cdc8d518f1476fa'
	},
	mcuzco: {
		range: [280_000, 320_000],
		previousRange: [350_000, 560_000],
		previousHash: '2ca52df7a74f5df44cd2529d60dd77a6d1cc1782fa2b663aaff3c795ac06ba09'
	}
} as const;
export const MONISL_GOLD_ALGORITHM_VERSION = 1;
const algorithmVersion = MONISL_GOLD_ALGORITHM_VERSION;
const originalArchive = new MtDungeonArchive();

export type MonislGoldRandomInt = (minInclusive: number, maxExclusive: number) => number;
type GoldArchive = Pick<MtDungeonArchive, 'definition' | 'configuration'>;
type DepositIdentity = { mapId: string; level: number; x: number; y: number };
type HistoricalDeposit = DepositIdentity & { weight: number };

export class MonislDungeonGoldError extends Error {
	constructor(public readonly code: 'invalid-definition' | 'invalid-random-value' | 'incompatible-existing-reserve') {
		super(code);
	}
}

function identityTuple({ mapId, level, x, y }: DepositIdentity) {
	return [mapId, level, x, y] as const;
}

function depositKey(deposit: DepositIdentity): string {
	return JSON.stringify(identityTuple(deposit));
}

function inBounds(value: number, size: number): boolean {
	return Number.isSafeInteger(value) && value >= 0 && value < size;
}

export function readMonislGoldDefinition(dungeonId: string, archive: GoldArchive) {
	if (!Object.hasOwn(goldSpecifications, dungeonId)) throw new MonislDungeonGoldError('invalid-definition');
	const { range, previousRange, previousHash } = goldSpecifications[dungeonId as keyof typeof goldSpecifications];
	const [min, max] = range;
	const definition = archive.definition(dungeonId);
	if (definition.id !== dungeonId) throw new MonislDungeonGoldError('invalid-definition');

	const deposits: HistoricalDeposit[] = [];
	const seen = new Set<string>();
	const stages = definition.stages.map((_, stageIndex) => {
		const mapId = dungeonId + '_' + stageIndex;
		const { mapId: loadedMapId, map } = archive.configuration(mapId);
		if (
			loadedMapId !== mapId ||
			!Number.isSafeInteger(map.width) ||
			map.width <= 0 ||
			!Number.isSafeInteger(map.height) ||
			map.height <= 0 ||
			!map.levels.length
		) {
			throw new MonislDungeonGoldError('invalid-definition');
		}
		for (const [level, floor] of map.levels.entries()) {
			const floorDeposits: HistoricalDeposit[] = [];
			for (const { item } of floor.rooms) {
				if (item?.kind !== 'IGold') continue;
				const { x, y, value: weight } = item;
				if (
					!inBounds(x, map.width) ||
					!inBounds(y, map.height) ||
					floor.table[x]?.[y] !== true ||
					!Number.isInteger(weight) ||
					weight < 1 ||
					weight > 255
				) {
					throw new MonislDungeonGoldError('invalid-definition');
				}
				const deposit = { mapId, level, x, y, weight };
				const key = depositKey(deposit);
				if (seen.has(key)) throw new MonislDungeonGoldError('invalid-definition');
				seen.add(key);
				floorDeposits.push(deposit);
			}
			deposits.push(...floorDeposits.sort((a, b) => a.x - b.x || a.y - b.y));
		}
		return [mapId, map.width, map.height, map.levels.length];
	});
	if (!deposits.length) throw new MonislDungeonGoldError('invalid-definition');

	// Version the canonical format independently of the allocation algorithm. No localized text or object key order.
	const tiles = deposits.map(deposit => [...identityTuple(deposit), deposit.weight]);
	const hashFor = (bounds: readonly [number, number]) =>
		createHash('sha256')
			.update(JSON.stringify(['monisl-gold-definition-v1', dungeonId, bounds, stages, tiles]), 'utf8')
			.digest('hex');
	const [previousMin, previousMax] = previousRange;
	const previous =
		hashFor(previousRange) === previousHash
			? { min: previousMin, max: previousMax, definitionHash: previousHash }
			: null;
	return { dungeonId, min, max, definitionHash: hashFor(range), deposits, previous };
}

/** The stored hash selects the original limits, after checking the historical map and weights. */
export function getMonislGoldReserveRange(
	definition: ReturnType<typeof readMonislGoldDefinition>,
	definitionHash: string
): { min: number; max: number } | null {
	if (definitionHash === definition.definitionHash) return definition;
	return definition.previous?.definitionHash === definitionHash ? definition.previous : null;
}

function draw(random: MonislGoldRandomInt, minInclusive: number, maxExclusive: number): number {
	const value = random(minInclusive, maxExclusive);
	if (!Number.isSafeInteger(value) || value < minInclusive || value >= maxExclusive)
		throw new MonislDungeonGoldError('invalid-random-value');
	return value;
}

function allocate(definition: ReturnType<typeof readMonislGoldDefinition>, random: MonislGoldRandomInt) {
	const totalGold = draw(random, definition.min, definition.max + 1);
	// Uniform basis points: 8000..12000 inclusive. The common denominator cancels when normalizing.
	const adjusted = definition.deposits.map(({ weight }) => BigInt(weight * draw(random, 8000, 12001)));
	const adjustedSum = adjusted.reduce((sum, weight) => sum + weight, 0n);
	let remaining = totalGold;
	const deposits = definition.deposits.map(({ mapId, level, x, y }, index) => {
		const amount =
			index === definition.deposits.length - 1
				? remaining
				: Number((BigInt(totalGold) * adjusted[index]!) / adjustedSum);
		remaining -= amount;
		return { mapId, level, x, y, amount };
	});
	return {
		dungeonId: definition.dungeonId,
		totalGold,
		algorithmVersion,
		definitionHash: definition.definitionHash,
		deposits
	};
}

export function generateMonislGoldAllocation(
	dungeonId: string,
	random: MonislGoldRandomInt = randomInt,
	archive: GoldArchive = originalArchive
) {
	return allocate(readMonislGoldDefinition(dungeonId, archive), random);
}

/** Only call inside the first collection's transaction, after acquiring the account gameplay lock.
 * Any uniqueness conflict aborts the caller's transaction. An existing allocation is never rewritten.
 */
export async function getOrCreateMonislGoldReserveTx(
	tx: Pick<Prisma.TransactionClient, 'monislDungeonGoldReserve' | 'monislDungeonGoldDeposit'>,
	userId: string,
	dungeonId: string,
	random: MonislGoldRandomInt = randomInt,
	archive: GoldArchive = originalArchive
) {
	const definition = readMonislGoldDefinition(dungeonId, archive);
	const identity = { userId, dungeonId };
	let reserve = await tx.monislDungeonGoldReserve.findUnique({ where: { userId_dungeonId: identity } });
	if (reserve) {
		const bounds = getMonislGoldReserveRange(definition, reserve.definitionHash);
		if (
			reserve.algorithmVersion !== algorithmVersion ||
			!bounds ||
			reserve.totalGold < bounds.min ||
			reserve.totalGold > bounds.max
		) {
			throw new MonislDungeonGoldError('incompatible-existing-reserve');
		}
	} else {
		const { deposits, ...metadata } = allocate(definition, random);
		reserve = await tx.monislDungeonGoldReserve.create({
			data: { ...metadata, userId, deposits: { create: deposits } }
		});
	}

	// A direct query preserves exact TIMESTAMPTZ instants with the Prisma PostgreSQL adapter.
	const rows = await tx.monislDungeonGoldDeposit.findMany({ where: identity });
	const byIdentity = new Map(rows.map(row => [depositKey(row), row]));
	const deposits = definition.deposits.map(deposit => byIdentity.get(depositKey(deposit)));
	if (
		rows.length !== deposits.length ||
		deposits.some(deposit => !deposit) ||
		rows.reduce((sum, { amount }) => sum + amount, 0) !== reserve.totalGold
	) {
		throw new MonislDungeonGoldError('incompatible-existing-reserve');
	}
	return { reserve, deposits: deposits.filter(deposit => deposit !== undefined) };
}
