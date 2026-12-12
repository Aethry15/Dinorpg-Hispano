import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import {
	applyMtDungeonCommandBatch,
	settleMtDungeonInteraction
} from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { DungeonCommand } from '@dinorpg/core/models/dungeon/dungeon.types.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { assertMtDungeonAvailable, isMonislDungeon } from '../mtDungeonSuspension.js';
import { mtDungeonRunData, readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { getOrCreateMonislGoldReserveTx, MonislDungeonGoldError } from './monislDungeonGold.service.js';
import type { MtDungeonArchive } from './mtDungeonArchive.service.js';
import type { MtDungeonGoldSettlement } from './mtDungeonGold.service.js';
import {
	assertMonislDungeonRewardFightClear,
	assertMonislDungeonRewardParty,
	assertNoUnattributedMonislFlags
} from './mtDungeonMonislSettlementGuards.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

const MAX_WALLET_GOLD = 2_147_483_647;
const reject = (code: string, statusCode = 409) => new ExpectedError(code, { statusCode });

async function assertNoUnattributedGold(
	tx: Prisma.TransactionClient,
	archive: MtDungeonArchive,
	userId: string,
	dungeonId: string
) {
	// The shared legacy pool never attributed withdrawals to a user, leader or tile.
	const pool = await tx.mtDungeonGoldPool.findUnique({ where: { dungeonId } });
	if (pool && (pool.initialGold !== archive.definition(dungeonId).gold || pool.remainingGold !== pool.initialGold))
		throw reject('gold-review-required');

	const claimed = await tx.monislDungeonGoldDeposit.findMany({
		where: { userId, dungeonId, claimedAt: { not: null } },
		select: { mapId: true, level: true, x: true, y: true }
	});
	const proven = new Set(claimed.map(row => [row.mapId, row.level, row.x, row.y].join(':')));
	const unprovenByMap = new Map<string, { flags: Set<number>; size: number }>();
	for (const [stage] of archive.definition(dungeonId).stages.entries()) {
		const mapId = dungeonId + '_' + stage;
		const { map } = archive.configuration(mapId);
		const flags = new Set<number>();
		for (const [level, floor] of map.levels.entries()) {
			for (const { item } of floor.rooms) {
				if (item?.kind === 'IGold' && !proven.has([mapId, level, item.x, item.y].join(':'))) {
					flags.add(getMtFlagIndex(map, level, item.x, item.y));
				}
			}
		}
		unprovenByMap.set(mapId, { flags, size: map.width * map.height * map.levels.length });
	}

	await assertNoUnattributedMonislFlags(tx, archive, userId, dungeonId, unprovenByMap, 'gold-review-required');
}

/** The command handler already holds the gameplay lock through this transaction's commit. */
export async function settleMonislDungeonGoldArrival(
	archive: MtDungeonArchive,
	identity: MtSessionIdentity,
	expectedRevision: number,
	mapId: string,
	commands: readonly DungeonCommand[]
): Promise<MtDungeonGoldSettlement> {
	if (!isMonislDungeon(mapId)) throw reject('invalid-gold', 422);
	const dungeonId = mapId.split('_', 1)[0]!;
	const cfg = archive.configuration(mapId);
	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			return await prisma.$transaction(
				async tx => {
					assertMtDungeonAvailable(mapId);
					const run = await tx.mtDungeonRun.findFirst({
						where: { ...identity, mapId, revision: expectedRevision, leaderDinoz: { userId: identity.userId } }
					});
					if (!run) throw reject('stale-run');
					await assertMonislDungeonRewardParty(tx, identity, run.id, archive.definition(dungeonId).enter.place);
					await assertMonislDungeonRewardFightClear(tx, identity, run.id, dungeonId);

					const replay = applyMtDungeonCommandBatch(cfg, readMtDungeonRunSession(run), commands);
					if (!replay.ok || replay.session.pending?.kind !== 'gold') throw reject('invalid-gold', 422);
					const { x, y, l: level } = replay.session.pending.to;
					const depositKey = { userId: identity.userId, dungeonId, mapId, level, x, y };
					const recorded = await tx.monislDungeonGoldDeposit.findUnique({
						where: { userId_dungeonId_mapId_level_x_y: depositKey },
						select: { claimedAt: true }
					});
					if (!recorded?.claimedAt) await assertNoUnattributedGold(tx, archive, identity.userId, dungeonId);
					const { deposits } = await getOrCreateMonislGoldReserveTx(tx, identity.userId, dungeonId, undefined, archive);
					const deposit = deposits.find(
						row => row.mapId === mapId && row.level === level && row.x === x && row.y === y
					);
					if (!deposit) throw reject('gold-review-required');

					const walletKey = { userId: identity.userId, type: 'GOLD' as const };
					const goldAwarded = deposit.claimedAt === null ? deposit.amount : 0;
					if (deposit.claimedAt === null) {
						const claim = await tx.monislDungeonGoldDeposit.updateMany({
							where: { ...depositKey, claimedAt: null },
							data: { claimedAt: new Date() }
						});
						if (claim.count !== 1) throw reject('gold-conflict');
						const credit = await tx.userWallet.updateMany({
							where: { ...walletKey, amount: { gte: 0, lte: MAX_WALLET_GOLD - goldAwarded } },
							data: { amount: { increment: goldAwarded } }
						});
						if (credit.count !== 1) throw reject('invalid-wallet', 422);
					}
					const wallet = await tx.userWallet.findUnique({
						where: { userId_type: walletKey },
						select: { amount: true }
					});
					if (!wallet || wallet.amount < 0) throw reject('invalid-wallet', 422);

					const session = settleMtDungeonInteraction(cfg, replay.session, true);
					const updated = await tx.mtDungeonRun.updateMany({
						where: { id: run.id, ...identity, revision: expectedRevision, mapId },
						data: mtDungeonRunData(session)
					});
					if (updated.count !== 1) throw reject('stale-run');
					return { session, goldAwarded, walletGold: wallet.amount };
				},
				{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
			);
		} catch (error) {
			if (error instanceof MonislDungeonGoldError) throw reject('gold-review-required');
			if (!(error instanceof Prisma.PrismaClientKnownRequestError)) throw error;
			if (error.code === 'P2034' && attempt < 2) continue;
			if (error.code === 'P2034' || error.code === 'P2002') throw reject('gold-conflict');
			throw error;
		}
	}
	throw reject('gold-conflict');
}
