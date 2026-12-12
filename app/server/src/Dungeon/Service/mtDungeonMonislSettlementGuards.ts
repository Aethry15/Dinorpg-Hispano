import { evaluateMtDungeonActionGate } from '@dinorpg/core/models/dungeon/dungeon.actionGate.js';
import { restoreMtDungeonProgress } from '@dinorpg/core/models/dungeon/dungeon.progress.js';
import { createMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import type { MtDungeonArchive } from './mtDungeonArchive.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

const reject = (code: string) => new ExpectedError(code, { statusCode: 409 });

export async function getMonislDungeonSettlementParty(
	tx: Prisma.TransactionClient,
	identity: MtSessionIdentity,
	runId: string,
	entryPlace: string
) {
	const placeId = Object.values(placeListv2).find(place => place.name === entryPlace)?.placeId;
	const members = await tx.dinoz.findMany({
		where: { OR: [{ id: identity.leaderDinozId }, { leaderId: identity.leaderDinozId }] },
		select: {
			id: true,
			userId: true,
			leaderId: true,
			placeId: true,
			life: true,
			fight: true,
			state: true,
			followers: { take: 1, select: { id: true } }
		}
	});
	const leader = members.find(member => member.id === identity.leaderDinozId);
	if (
		placeId === undefined ||
		!leader ||
		leader.leaderId !== null ||
		members.some(
			member =>
				member.userId !== identity.userId ||
				member.placeId !== placeId ||
				member.state !== null ||
				(member.id !== leader.id && member.followers.length !== 0)
		) ||
		(await tx.mtDungeonRun.findFirst({
			where: { id: { not: runId }, leaderDinozId: { in: members.map(member => member.id) } },
			select: { id: true }
		}))
	)
		throw reject('invalid-party');
	return { members, leader };
}

export async function assertMonislDungeonRewardParty(
	tx: Prisma.TransactionClient,
	identity: MtSessionIdentity,
	runId: string,
	entryPlace: string
) {
	const { members, leader } = await getMonislDungeonSettlementParty(tx, identity, runId, entryPlace);
	const actionGate = evaluateMtDungeonActionGate(members, identity.leaderDinozId);
	if (leader.life <= 0) throw reject('party-defeated');
	if (actionGate !== 'ready') throw reject(actionGate);
}

export async function assertMonislDungeonRewardFightClear(
	tx: Prisma.TransactionClient,
	identity: MtSessionIdentity,
	runId: string,
	dungeonId: string
) {
	if (
		(await tx.mtDungeonFightAttempt.count({ where: { runId, status: { in: ['PREPARED', 'PROCESSING', 'REVIEW'] } } })) >
			0 ||
		(await tx.mtDungeonFightRecovery.findFirst({
			where: { userId: identity.userId, dungeonId },
			select: { runId: true }
		}))
	)
		throw reject('fight-recovery-required');
}

export async function assertNoUnattributedMonislFlags(
	tx: Prisma.TransactionClient,
	archive: MtDungeonArchive,
	userId: string,
	dungeonId: string,
	unprovenByMap: ReadonlyMap<string, { flags: ReadonlySet<number>; size: number }>,
	reviewCode: 'gold-review-required' | 'chest-review-required'
) {
	const runs = await tx.mtDungeonRun.findMany({
		where: { userId, mapId: { startsWith: dungeonId + '_' } },
		select: { mapId: true, flags: true, stageStates: true }
	});
	const checkpoints = await tx.mtDungeonProgress.findMany({
		where: { userId, dungeonId },
		select: { stageStates: true }
	});
	const entry = createMtDungeonSession(archive.configuration(dungeonId + '_0'), false);
	const hasUnproven = (mapId: string, flags: readonly number[]) => {
		const unproven = unprovenByMap.get(mapId);
		return !unproven || flags.some(flag => flag < 0 || flag >= unproven.size || unproven.flags.has(flag));
	};
	try {
		if (runs.some(run => hasUnproven(run.mapId, run.flags))) throw reject(reviewCode);
		for (const row of [...runs, ...checkpoints]) {
			const { stageStates } = restoreMtDungeonProgress(entry, row.stageStates, mapId => archive.configuration(mapId));
			if (Object.entries(stageStates).some(([mapId, visit]) => hasUnproven(mapId, visit.flags))) {
				throw reject(reviewCode);
			}
		}
	} catch {
		// Unreadable snapshots cannot establish that a previous payout did not occur.
		throw reject(reviewCode);
	}
}
