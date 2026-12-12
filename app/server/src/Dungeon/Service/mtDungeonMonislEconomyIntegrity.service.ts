import { restoreMtDungeonProgress } from '@dinorpg/core/models/dungeon/dungeon.progress.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';

import type { Prisma } from '../../../../prisma/index.js';
import {
	getMonislGoldReserveRange,
	MONISL_GOLD_ALGORITHM_VERSION,
	readMonislGoldDefinition
} from './monislDungeonGold.service.js';
import type { MtDungeonArchive } from './mtDungeonArchive.service.js';

const dungeonIds = ['mbegin', 'mquetz', 'mcuzco'] as const;
export type MonislEconomyFilters = {
	userId?: string;
	dungeonId?: (typeof dungeonIds)[number];
	after?: string;
	limit: number;
};

type Classification = 'inconsistent' | 'insufficient-history' | 'manual-review';
type Reference = {
	mapId?: string;
	scenarioIndex?: number;
	level?: number;
	x?: number;
	y?: number;
	runId?: string;
	leaderDinozId?: number;
};
type Finding = Reference & { classification: Classification; code: string };
type AccountRecord = { userId: string; dungeonId: string };

const tileKey = ({ mapId, level, x, y }: Required<Pick<Reference, 'mapId' | 'level' | 'x' | 'y'>>) =>
	JSON.stringify([mapId, level, x, y]);
const chestKey = (mapId: string, scenarioIndex: number) => JSON.stringify([mapId, scenarioIndex]);

function definitionFor(archive: MtDungeonArchive, dungeonId: string) {
	const gold = readMonislGoldDefinition(dungeonId, archive);
	const original = archive.definition(dungeonId);
	const maps = original.stages.map((_, index) => archive.configuration(dungeonId + '_' + index));
	const chests = maps.flatMap(({ map, mapId }, index) =>
		map.levels.flatMap((level, l) =>
			level.rooms.flatMap(({ item }) => {
				if (item?.kind !== 'IScenario') return [];
				const scenario = original.stages[index]?.scenarios[item.value];
				if (scenario?.icon !== 'chest' || scenario.kind.type !== 'object') return [];
				return [
					{
						mapId,
						scenarioIndex: item.value,
						itemKey: scenario.kind.key,
						quantity: scenario.kind.count,
						flag: getMtFlagIndex(map, l, item.x, item.y)
					}
				];
			})
		)
	);
	return { gold, maps, chests, globalInitialGold: original.gold, finalMapId: maps.at(-1)!.mapId };
}

export async function readMonislEconomyIntegrityPage(
	tx: Prisma.TransactionClient,
	query: MonislEconomyFilters,
	archive: MtDungeonArchive
) {
	const selected = query.dungeonId ? [query.dungeonId] : dungeonIds;
	const limit = Math.max(1, Math.min(50, query.limit));
	const accounts = await tx.user.findMany({
		where: { id: { equals: query.userId, gt: query.after } },
		orderBy: { id: 'asc' },
		take: limit + 1,
		select: { id: true }
	});
	const page = accounts.slice(0, limit);
	const userIds = page.map(row => row.id);
	const nextAfter = accounts.length > limit ? userIds.at(-1)! : null;
	if (!userIds.length) return { entries: [], nextAfter };

	const definitions = selected.map(id => definitionFor(archive, id));
	const where = { userId: { in: userIds }, dungeonId: { in: [...selected] } };
	const byMap = { userId: { in: userIds }, OR: selected.map(id => ({ mapId: { startsWith: id + '_' } })) };
	const economicLimit = page.length * selected.length * 48 + 1;
	const historyLimit = page.length * selected.length * 32 + 1;
	const [reserves, deposits, claims, completions, pools, runs, saved, exits] = await Promise.all([
		tx.monislDungeonGoldReserve.findMany({ where }),
		tx.monislDungeonGoldDeposit.findMany({
			where,
			orderBy: [
				{ userId: 'asc' },
				{ dungeonId: 'asc' },
				{ mapId: 'asc' },
				{ level: 'asc' },
				{ x: 'asc' },
				{ y: 'asc' }
			],
			take: economicLimit
		}),
		tx.monislDungeonChestClaim.findMany({
			where,
			orderBy: [{ userId: 'asc' }, { dungeonId: 'asc' }, { mapId: 'asc' }, { scenarioIndex: 'asc' }],
			take: economicLimit
		}),
		tx.monislDungeonCompletion.findMany({ where }),
		tx.mtDungeonGoldPool.findMany({ where: { dungeonId: { in: [...selected] } } }),
		tx.mtDungeonRun.findMany({
			where: byMap,
			orderBy: { id: 'asc' },
			take: historyLimit,
			select: { id: true, userId: true, leaderDinozId: true, mapId: true, flags: true, stageStates: true }
		}),
		tx.mtDungeonProgress.findMany({
			where,
			orderBy: [{ userId: 'asc' }, { leaderDinozId: 'asc' }, { dungeonId: 'asc' }],
			take: historyLimit,
			select: { userId: true, leaderDinozId: true, dungeonId: true, stageStates: true }
		}),
		tx.mtDungeonSuspendedExit.findMany({
			where: byMap,
			orderBy: { runId: 'asc' },
			take: historyLimit,
			select: { userId: true, runId: true, mapId: true, createdAt: true }
		})
	]);
	const economicTruncated = [deposits, claims].some(rows => rows.length === economicLimit);
	const historicalTruncated = [runs, saved, exits].some(rows => rows.length === historyLimit);
	const latest = Date.now() + 60_000;
	const validDate = (value: Date) => Number.isFinite(value.getTime()) && value.getTime() <= latest;

	const entries = userIds.flatMap(userId =>
		definitions.map(({ gold, maps, chests, globalInitialGold, finalMapId }) => {
			const { dungeonId } = gold;
			const owned = (row: AccountRecord) => row.userId === userId && row.dungeonId === dungeonId;
			const inDungeon = (row: { userId: string; mapId: string }) =>
				row.userId === userId && row.mapId.startsWith(dungeonId + '_');
			const findings: Finding[] = [];
			const add = (classification: Classification, code: string, reference: Reference = {}) =>
				findings.push({ classification, code, ...reference });
			if (economicTruncated) add('manual-review', 'economic-inspection-limit');
			if (historicalTruncated) add('manual-review', 'historical-inspection-limit');

			const reserve = reserves.find(owned);
			const rows = deposits.filter(owned);
			const paid = rows.filter(row => row.claimedAt !== null);
			const sum = (values: typeof rows) => values.reduce((total, row) => total + row.amount, 0);
			const expectedTiles = new Set(gold.deposits.map(tileKey));
			const rowKeys = new Set(rows.map(tileKey));
			const paidKeys = new Set(paid.map(tileKey));
			if (reserve) {
				const bounds = getMonislGoldReserveRange(gold, reserve.definitionHash);
				if (reserve.algorithmVersion !== MONISL_GOLD_ALGORITHM_VERSION) add('inconsistent', 'gold-algorithm-version');
				if (!bounds) add('inconsistent', 'gold-definition-hash');
				else if (reserve.totalGold < bounds.min || reserve.totalGold > bounds.max)
					add('inconsistent', 'gold-total-range');
				if (!validDate(reserve.createdAt)) add('inconsistent', 'gold-reserve-date');
				if (!economicTruncated) {
					if (rows.length !== gold.deposits.length) add('inconsistent', 'gold-deposit-count');
					if (sum(rows) !== reserve.totalGold) add('inconsistent', 'gold-allocation-sum');
					for (const { mapId, level, x, y } of gold.deposits)
						if (!rowKeys.has(tileKey({ mapId, level, x, y })))
							add('inconsistent', 'gold-deposit-missing', { mapId, level, x, y });
				}
			}
			for (const row of rows) {
				const { mapId, level, x, y, amount, claimedAt } = row;
				const ref = { mapId, level, x, y };
				if (!expectedTiles.has(tileKey(row))) add('inconsistent', 'gold-deposit-unexpected', ref);
				if (!Number.isSafeInteger(amount) || amount <= 0) add('inconsistent', 'gold-deposit-amount', ref);
				if (claimedAt && (!validDate(claimedAt) || (reserve && claimedAt < reserve.createdAt)))
					add('inconsistent', 'gold-claim-date', ref);
			}

			const pool = pools.find(row => row.dungeonId === dungeonId);
			if (pool) {
				if (pool.initialGold !== globalInitialGold || pool.remainingGold < 0 || pool.remainingGold > pool.initialGold)
					add('inconsistent', 'legacy-global-pool-incompatible');
				if (pool.remainingGold !== pool.initialGold) add('insufficient-history', 'legacy-global-gold-not-attributable');
			}
			const chestClaims = claims.filter(owned);
			const expectedChests = new Set(chests.map(chest => chestKey(chest.mapId, chest.scenarioIndex)));
			const claimedChests = new Set(chestClaims.map(row => chestKey(row.mapId, row.scenarioIndex)));
			for (const { mapId, scenarioIndex, claimedAt } of chestClaims) {
				if (!expectedChests.has(chestKey(mapId, scenarioIndex)))
					add('inconsistent', 'chest-not-an-object-scenario', { mapId, scenarioIndex });
				if (!validDate(claimedAt)) add('inconsistent', 'chest-claim-date', { mapId, scenarioIndex });
			}
			const completion = completions.find(owned);
			if (completion) {
				if (completion.finalMapId !== finalMapId)
					add('inconsistent', 'completion-final-map', { mapId: completion.finalMapId });
				if (!validDate(completion.completedAt)) add('inconsistent', 'completion-date');
			}

			const mapById = new Map(maps.map(cfg => [cfg.mapId, cfg]));
			const legacyFlags = new Map<string, Map<number, { code: string; ref: Reference }>>();
			for (const cfg of maps) legacyFlags.set(cfg.mapId, new Map());
			if (!economicTruncated) {
				for (const { mapId, level, x, y } of gold.deposits) {
					const ref = { mapId, level, x, y };
					if (!paidKeys.has(tileKey(ref)))
						legacyFlags.get(mapId)!.set(getMtFlagIndex(mapById.get(mapId)!.map, level, x, y), {
							code: 'historical-gold-flag-without-claim',
							ref
						});
				}
				for (const { mapId, scenarioIndex, flag } of chests)
					if (!claimedChests.has(chestKey(mapId, scenarioIndex)))
						legacyFlags
							.get(mapId)!
							.set(flag, { code: 'historical-chest-flag-without-claim', ref: { mapId, scenarioIndex } });
			}
			const checkFlags = (mapId: string, flags: readonly number[], ref: Reference) => {
				const cfg = mapById.get(mapId);
				if (!cfg || flags.some(flag => flag < 0 || flag >= cfg.map.width * cfg.map.height * cfg.map.levels.length)) {
					add('manual-review', 'unreadable-historical-flags', { ...ref, mapId });
					return;
				}
				for (const flag of new Set(flags)) {
					const candidate = legacyFlags.get(mapId)?.get(flag);
					if (candidate) add('insufficient-history', candidate.code, { ...ref, ...candidate.ref });
				}
			};
			const currentRuns = runs.filter(inDungeon);
			for (const row of [...currentRuns, ...saved.filter(owned)]) {
				const ref = { leaderDinozId: row.leaderDinozId, ...('id' in row ? { runId: row.id } : {}) };
				const flagsByMap = new Map<string, readonly number[]>();
				if ('mapId' in row) flagsByMap.set(row.mapId, row.flags);
				try {
					const { stageStates } = restoreMtDungeonProgress(
						createMtDungeonSession(maps[0]!, false),
						row.stageStates,
						id => archive.configuration(id)
					);
					for (const [mapId, stage] of Object.entries(stageStates)) {
						flagsByMap.set(mapId, [...(flagsByMap.get(mapId) ?? []), ...stage.flags]);
					}
				} catch {
					add('manual-review', 'unreadable-historical-state', ref);
				}
				for (const [mapId, flags] of flagsByMap) checkFlags(mapId, flags, ref);
			}
			const suspendedExits = exits
				.filter(inDungeon)
				.map(({ runId, mapId, createdAt }) => ({ runId, mapId, createdAt }));
			for (const { runId, mapId, createdAt } of suspendedExits) {
				if (!mapById.has(mapId) || !validDate(createdAt))
					add('manual-review', 'suspended-exit-incompatible', { runId, mapId });
			}
			return {
				userId,
				dungeonId,
				coherent: findings.length === 0,
				findings,
				reserve: reserve
					? {
							...reserve,
							expectedDepositCount: gold.deposits.length,
							assignedDepositCount: economicTruncated ? null : rows.length,
							assignedGold: economicTruncated ? null : sum(rows),
							claimedGold: economicTruncated ? null : sum(paid),
							pendingGold: economicTruncated ? null : sum(rows) - sum(paid),
							claimedDepositCount: economicTruncated ? null : paid.length,
							pendingDepositCount: economicTruncated ? null : rows.length - paid.length,
							deposits: rows.map(({ mapId, level, x, y, amount, claimedAt }) => ({
								mapId,
								level,
								x,
								y,
								amount,
								claimedAt
							}))
						}
					: null,
				legacyPool: pool ?? null,
				chests: chests.map(({ mapId, scenarioIndex, itemKey, quantity }) => ({
					mapId,
					scenarioIndex,
					itemKey,
					quantity
				})),
				chestClaims,
				completion: completion ?? null,
				expectedFinalMapId: finalMapId,
				// Evacuation receipts prove an exit during suspension, never a successful final exit.
				suspendedExits,
				normalExitCorrelation: 'not-recorded' as const
			};
		})
	);
	return { entries, nextAfter };
}
