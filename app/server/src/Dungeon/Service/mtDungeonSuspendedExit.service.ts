import { describeMtDungeonPendingEncounter } from '@dinorpg/core/models/dungeon/dungeon.encounter.js';
import { MT_GUARDIAN_TRIAL_INDEX } from '@dinorpg/core/models/dungeon/dungeon.guardianTrial.js';
import {
	isValidMtDungeonSession,
	type MtDungeonSession,
	type MtSessionConfiguration
} from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { type MtDungeonFightAttempt, type MtDungeonRun, Prisma } from '../../../../prisma/index.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { hasPrivateMonislFightSeed, isMtDungeonSuspended } from '../mtDungeonSuspension.js';
import { readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { assertMtDungeonCheckpointCompatible, saveMtDungeonProgress } from './mtDungeonProgress.service.js';
import { getMtDungeonArchive } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

const reject = (code: string, statusCode = 409) => new ExpectedError(code, { statusCode });
type Archive = ReturnType<typeof getMtDungeonArchive>;

function verifiedCheckpoint(run: MtDungeonRun, dungeonId: string, archive: Archive, saved: unknown) {
	try {
		const cfg = archive.configuration(run.mapId);
		const session = readMtDungeonRunSession(run);
		if (!isValidMtDungeonSession(session, cfg)) throw new Error('Invalid live session');
		assertMtDungeonCheckpointCompatible(session, cfg, saved, mapId => archive.configuration(mapId));
		return { cfg, session, definition: archive.definition(dungeonId) };
	} catch {
		throw reject('invalid-checkpoint');
	}
}

type Checkpoint = {
	cfg: MtSessionConfiguration;
	session: MtDungeonSession;
	definition: ReturnType<Archive['definition']>;
};

export function bindsCleanPreparation(
	attempt: MtDungeonFightAttempt,
	{ cfg, session, definition }: Checkpoint
): boolean {
	const pending = session.pending;
	if (
		!(
			hasPrivateMonislFightSeed(attempt) ||
			(attempt.atomicPreparationVersion === 1 && attempt.fightSeed === attempt.token)
		) ||
		attempt.result !== null ||
		attempt.mapId !== session.mapId ||
		attempt.revision !== session.revision ||
		!session.locked ||
		!pending ||
		pending.flag === null ||
		session.flags.includes(pending.flag) ||
		attempt.pendingJson !== JSON.stringify(pending) ||
		!attempt.monsterKeys.length ||
		attempt.monsterKeys.some(key => key === 'any' || !Object.hasOwn(monsterByKey, key))
	)
		return false;
	try {
		const encounter = describeMtDungeonPendingEncounter({
			session,
			configuration: cfg,
			definition,
			localized: definition,
			languageUsed: 'fr'
		});
		if (encounter?.kind === 'guardian') {
			return (
				attempt.scenarioIndex === MT_GUARDIAN_TRIAL_INDEX &&
				attempt.monsterKeys.every(key => definition.monsters.includes(key))
			);
		}
		return (
			encounter?.kind === 'scenario-combat' &&
			pending.itemValue === attempt.scenarioIndex &&
			JSON.stringify(encounter.monsterKeys) === JSON.stringify(attempt.monsterKeys)
		);
	} catch {
		return false;
	}
}

async function validateAttempts(
	tx: Prisma.TransactionClient,
	run: MtDungeonRun,
	checkpoint: Checkpoint
): Promise<Prisma.InputJsonObject | undefined> {
	const attempts = await tx.mtDungeonFightAttempt.findMany({ where: { runId: run.id } });
	if (attempts.some(attempt => attempt.status === 'PROCESSING' || attempt.status === 'REVIEW'))
		throw reject('review-required');
	const receipts = await tx.mtDungeonFightReceipt.findMany({
		where: {
			OR: [
				{ runId: run.id },
				{ attemptId: { in: attempts.map(a => a.id) } },
				{ token: { in: attempts.map(a => a.token) } }
			]
		},
		select: {
			attemptId: true,
			token: true,
			runId: true,
			userId: true,
			leaderDinozId: true,
			scenarioIndex: true,
			result: true
		}
	});
	if (
		receipts.some(
			receipt =>
				!receipt.result ||
				typeof receipt.result !== 'object' ||
				Array.isArray(receipt.result) ||
				typeof receipt.result.result !== 'boolean' ||
				!attempts.some(
					attempt =>
						attempt.status === 'COMPLETED' &&
						receipt.attemptId === attempt.id &&
						receipt.token === attempt.token &&
						receipt.runId === run.id &&
						receipt.userId === run.userId &&
						receipt.leaderDinozId === run.leaderDinozId &&
						receipt.scenarioIndex === attempt.scenarioIndex
				)
		)
	)
		throw reject('unverified-attempt');

	let cancelled: Prisma.InputJsonObject | undefined;
	for (const attempt of attempts) {
		if (attempt.status === 'COMPLETED' && receipts.some(receipt => receipt.attemptId === attempt.id)) continue;
		if (cancelled || attempt.status !== 'PREPARED' || !bindsCleanPreparation(attempt, checkpoint))
			throw reject('unverified-attempt');
		const clean = await tx.mtDungeonFightAttempt.findFirst({
			where: {
				id: attempt.id,
				status: 'PREPARED',
				atomicPreparationVersion: attempt.atomicPreparationVersion,
				result: { equals: Prisma.DbNull }
			},
			select: { id: true }
		});
		if (!clean) throw reject('unverified-attempt');
		cancelled = {
			attemptId: attempt.id,
			token: attempt.token,
			mapId: attempt.mapId,
			revision: attempt.revision,
			scenarioIndex: attempt.scenarioIndex,
			pendingJson: attempt.pendingJson,
			monsterKeys: attempt.monsterKeys,
			fightSeed: attempt.fightSeed,
			atomicPreparationVersion: attempt.atomicPreparationVersion,
			reason: 'suspended-exit'
		};
	}
	return cancelled;
}

/** Only the current owner may release a verified party at its original entrance. */
export async function leaveSuspendedMtDungeon(identity: MtSessionIdentity, runId: string, revision: number) {
	if (!Number.isSafeInteger(revision) || revision < 0) throw reject('conflict');
	for (let retry = 0; ; retry++) {
		try {
			return await withUserGameplayTransaction(
				identity.userId,
				async tx => {
					const previous = await tx.mtDungeonSuspendedExit.findFirst({ where: { runId, ...identity } });
					if (previous) {
						if (previous.revision !== revision) throw reject('conflict');
						return {
							runId: previous.runId,
							placeId: previous.entrancePlaceId,
							cancelledPrepared: previous.cancelledAttempt !== null
						};
					}
					const run = await tx.mtDungeonRun.findFirst({ where: { id: runId, ...identity } });
					if (!run) throw reject('not-found', 404);
					if (!isMtDungeonSuspended(run.mapId)) throw reject('not-suspended');
					if (run.revision !== revision) throw reject('conflict');
					if (await tx.mtDungeonFightRecovery.findUnique({ where: { runId }, select: { runId: true } }))
						throw reject('review-required');

					const dungeonId = run.mapId.split('_', 1)[0]!;
					const archive = getMtDungeonArchive();
					const saved = await tx.mtDungeonProgress.findUnique({
						where: { userId_leaderDinozId_dungeonId: { ...identity, dungeonId } },
						select: { stageStates: true }
					});
					const checkpoint = verifiedCheckpoint(run, dungeonId, archive, saved?.stageStates);
					const placeId = Object.values(placeListv2).find(
						place => place.name === checkpoint.definition.enter.place
					)?.placeId;
					const members = await tx.dinoz.findMany({
						where: { OR: [{ id: identity.leaderDinozId }, { leaderId: identity.leaderDinozId }] },
						select: {
							id: true,
							userId: true,
							leaderId: true,
							placeId: true,
							followers: { take: 1, select: { id: true } }
						}
					});
					const root = members.find(member => member.id === identity.leaderDinozId);
					if (
						placeId === undefined ||
						root?.leaderId !== null ||
						members.some(
							member =>
								member.userId !== identity.userId ||
								member.placeId !== placeId ||
								(member.id !== identity.leaderDinozId && member.followers.length > 0)
						)
					)
						throw reject('invalid-party');
					if (
						await tx.mtDungeonRun.findFirst({
							where: { id: { not: runId }, leaderDinozId: { in: members.map(member => member.id) } },
							select: { id: true }
						})
					)
						throw reject('invalid-party');

					const cancelledAttempt = await validateAttempts(tx, run, checkpoint);
					await saveMtDungeonProgress(tx, identity, checkpoint.session, checkpoint.cfg);
					await tx.mtDungeonSuspendedExit.create({
						data: { runId, ...identity, mapId: run.mapId, revision, entrancePlaceId: placeId, cancelledAttempt }
					});
					// The world location was verified above. Exit does not mutate the party or settle a fight.
					const removed = await tx.mtDungeonRun.deleteMany({
						where: { id: runId, ...identity, revision, mapId: run.mapId }
					});
					if (removed.count !== 1) throw reject('conflict');
					return { runId: run.id, placeId, cancelledPrepared: cancelledAttempt !== undefined };
				},
				{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
			);
		} catch (error) {
			if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !['P2034', 'P2002'].includes(error.code))
				throw error;
			if (retry >= 2) throw reject('conflict');
		}
	}
}
