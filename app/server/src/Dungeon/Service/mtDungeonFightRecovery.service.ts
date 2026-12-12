import { createHash } from 'node:crypto';

import { describeMtDungeonPendingEncounter } from '@dinorpg/core/models/dungeon/dungeon.encounter.js';
import { MT_GUARDIAN_TRIAL_INDEX } from '@dinorpg/core/models/dungeon/dungeon.guardianTrial.js';
import { restoreMtDungeonProgress, snapshotMtDungeonProgress } from '@dinorpg/core/models/dungeon/dungeon.progress.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { createMtDungeonSession, isValidMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { isBoundMtFightReceipt, isPlayableFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';

import { Prisma, Role } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { saveMtDungeonProgress } from './mtDungeonProgress.service.js';
import { getMtDungeonArchive } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

export class MtDungeonFightRecoveryError extends Error {
	constructor(public readonly code: 'forbidden' | 'not-found' | 'conflict' | 'unsafe-release') {
		super('MT dungeon fight recovery: ' + code);
	}
}

const admin = { in: [Role.ADMIN, Role.SUPER_ADMIN] };
const uncertain = (status: string) => status === 'PROCESSING' || status === 'REVIEW';
const dungeonOf = (mapId: string) => /^([a-z][a-z0-9]*)_(0|[1-9][0-9]*)$/.exec(mapId)?.[1];
const storedJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export async function assertOperator(db: Pick<Prisma.TransactionClient, 'user'>, operatorId: string) {
	const operator = await db.user.findFirst({ where: { id: operatorId, role: admin }, select: { id: true } });
	if (!operator) throw new MtDungeonFightRecoveryError('forbidden');
}

/** Evidence shows today's party, not the historical fight roster. Neither dates nor player balances prove settlement. */
async function readEvidence(db: Prisma.TransactionClient, runId: string) {
	const run = await db.mtDungeonRun.findUnique({ where: { id: runId } });
	if (!run) throw new MtDungeonFightRecoveryError('not-found');
	// Read timestamp columns directly. Prisma's JSON relation loading decodes timestamptz differently.
	const attempts = await db.mtDungeonFightAttempt.findMany({ where: { runId }, orderBy: { revision: 'asc' } });
	const parties = await db.dinoz.findMany({
		where: { OR: [{ id: run.leaderDinozId }, { leaderId: run.leaderDinozId }] },
		orderBy: { id: 'asc' },
		select: { id: true, userId: true, leaderId: true, placeId: true, life: true, experience: true, fight: true }
	});
	const receipts = await db.mtDungeonFightReceipt.findMany({
		where: { OR: [{ runId }, { token: { in: attempts.map(attempt => attempt.token) } }] },
		orderBy: { attemptId: 'asc' },
		select: {
			attemptId: true,
			token: true,
			userId: true,
			leaderDinozId: true,
			runId: true,
			scenarioIndex: true,
			result: true
		}
	});
	const dungeonId = dungeonOf(run.mapId);
	const progress = dungeonId
		? await db.mtDungeonProgress.findUnique({
				where: { userId_leaderDinozId_dungeonId: { userId: run.userId, leaderDinozId: run.leaderDinozId, dungeonId } }
			})
		: null;
	const sibling = dungeonId
		? await db.mtDungeonRun.findFirst({
				where: { userId: run.userId, id: { not: runId }, mapId: { startsWith: dungeonId + '_' } },
				select: { id: true }
			})
		: null;
	return { run, attempts, parties, receipts, progress, dungeonId, sibling };
}
type Evidence = Awaited<ReturnType<typeof readEvidence>>;

function archiveEvidence({ run, attempts, parties, receipts, progress, sibling }: Evidence) {
	return {
		run: { ...run, fog: run.fog === null ? null : [...run.fog] },
		attempts,
		parties,
		receipts: receipts.map(({ result: _result, ...reference }) => reference),
		progress,
		sibling
	};
}

function fingerprint(evidence: Evidence): string {
	return createHash('sha256')
		.update(JSON.stringify(archiveEvidence(evidence)))
		.digest('hex');
}

function isLegacyResultEvidence(value: Prisma.JsonValue, leaderDinozId: number, mapId: string): boolean {
	if (!isJsonObject(value)) return false;
	if (isPlayableFightReceipt(value))
		return value.dungeonReturn === undefined || isBoundMtFightReceipt(value, leaderDinozId, mapId);
	const context = value.dungeonReturn;
	return (
		Object.keys(value).every(key => key === 'result' || key === 'dungeonReturn') &&
		typeof value.result === 'boolean' &&
		isJsonObject(context) &&
		context.leaderDinozId === leaderDinozId &&
		context.mapId === mapId
	);
}

function isJsonObject(value: Prisma.JsonValue | undefined): value is Prisma.JsonObject {
	return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}

function classify(
	evidence: Pick<Evidence, 'attempts' | 'run'> & {
		receipts: ReturnType<typeof archiveEvidence>['receipts'] | Evidence['receipts'];
	}
) {
	return evidence.attempts.map(({ id, token, mapId, revision, scenarioIndex, status, result, monsterKeys }) => {
		const receipt = evidence.receipts.find(r => r.attemptId === id || r.token === token);
		const receiptMatches =
			receipt?.attemptId === id &&
			receipt.token === token &&
			receipt.runId === evidence.run.id &&
			receipt.userId === evidence.run.userId &&
			receipt.leaderDinozId === evidence.run.leaderDinozId &&
			receipt.scenarioIndex === scenarioIndex &&
			status === 'COMPLETED';
		let classification = 'indeterminate';
		if (receipt) {
			if (!receiptMatches) classification = 'inconsistent-receipt';
			else if (!('result' in receipt)) classification = 'stored-receipt-reference';
			else if (isBoundMtFightReceipt(receipt.result, evidence.run.leaderDinozId, mapId))
				classification = 'atomic-receipt';
			else classification = 'malformed-receipt';
		} else if (status === 'COMPLETED' && result !== null) {
			classification = isLegacyResultEvidence(result, evidence.run.leaderDinozId, mapId)
				? 'stored-legacy-result'
				: 'malformed-legacy-result';
		} else if (status === 'PREPARED' && result === null) classification = 'prepared-needs-live-validation';
		return {
			id,
			mapId,
			revision,
			scenarioIndex,
			status,
			monsterKeys,
			classification,
			hasStoredResult: result !== null
		};
	});
}

function releasesFromVerifiedCheckpoint(evidence: Evidence, attemptId: string) {
	const { dungeonId, run, attempts, parties, progress } = evidence;
	const attempt = attempts.find(attempt => attempt.id === attemptId);
	if (
		!dungeonId ||
		evidence.sibling ||
		!attempt ||
		!uncertain(attempt.status) ||
		attempt.revision !== run.revision ||
		attempt.mapId !== run.mapId ||
		classify(evidence).some(
			entry => entry.classification === 'inconsistent-receipt' || entry.classification === 'malformed-receipt'
		) ||
		attempts.some(entry => dungeonOf(entry.mapId) !== dungeonId)
	)
		return null;

	const archive = getMtDungeonArchive();
	try {
		const config = archive.configuration(run.mapId);
		const definition = archive.definition(dungeonId);
		const origin = Object.values(placeListv2).find(place => place.name === definition.enter.place)?.placeId;
		const root = parties.find(member => member.id === run.leaderDinozId);
		if (
			origin === undefined ||
			root?.leaderId !== null ||
			parties.some(member => member.userId !== run.userId || member.placeId !== origin)
		)
			return null;
		const session = readMtDungeonRunSession(run);
		const pending = session.pending;
		if (
			!isValidMtDungeonSession(session, config) ||
			!session.locked ||
			!pending ||
			JSON.stringify(pending) !== attempt.pendingJson ||
			(pending.kind === 'guardian'
				? attempt.scenarioIndex !== MT_GUARDIAN_TRIAL_INDEX
				: pending.kind !== 'scenario' || pending.itemValue !== attempt.scenarioIndex || attempt.scenarioIndex < 0) ||
			!config.map.levels[pending.to.l]?.table[pending.to.x]?.[pending.to.y] ||
			pending.flag !== getMtFlagIndex(config.map, pending.to.l, pending.to.x, pending.to.y)
		)
			return null;

		const encounter = describeMtDungeonPendingEncounter({
			session,
			configuration: config,
			definition,
			localized: definition,
			languageUsed: 'fr'
		});
		if (encounter?.kind !== (pending.kind === 'guardian' ? 'guardian' : 'scenario-combat')) return null;
		const snapshots = snapshotMtDungeonProgress(session);
		const validate = (value: unknown) =>
			restoreMtDungeonProgress(createMtDungeonSession(config), value, mapId => archive.configuration(mapId));
		validate(snapshots);
		if (progress) {
			// Refuse divergent checkpoints instead of guessing which discovery or spent flag wins.
			const previous = validate(progress.stageStates).stageStates;
			for (const [mapId, stage] of Object.entries(previous)) {
				const next = snapshots[mapId];
				if (
					!next ||
					stage.keys.some((key, i) => key && !next.keys[i]) ||
					stage.flags.some(flag => !next.flags.includes(flag)) ||
					stage.fog?.some((bits, i) => (bits & (next.fog?.[i] ?? 0)) !== bits)
				)
					return null;
			}
		}
		return { config, session, dungeonId };
	} catch {
		return null;
	}
}

/** Inspection uses a consistent, read-only view and omits replay tokens and the original fight seed. */
export async function inspectMtDungeonFightRecovery(operatorId: string, runId: string) {
	return prisma.$transaction(
		async tx => {
			await assertOperator(tx, operatorId);
			const archived = await tx.mtDungeonFightRecovery.findUnique({
				where: { runId },
				select: {
					runId: true,
					userId: true,
					leaderDinozId: true,
					dungeonId: true,
					attemptId: true,
					operatorId: true,
					reason: true,
					fingerprint: true,
					releasedAt: true,
					evidence: true
				}
			});
			if (archived) {
				const { evidence, ...audit } = archived;
				const original = evidence as unknown as Evidence;
				return {
					state: 'released' as const,
					...audit,
					mapId: original.run.mapId,
					revision: original.run.revision,
					pending: original.run.pending,
					archivedParty: original.parties,
					attempts: classify(original)
				};
			}
			const evidence = await readEvidence(tx, runId);
			const { run, parties } = evidence;
			return {
				state: 'active' as const,
				runId,
				userId: run.userId,
				leaderDinozId: run.leaderDinozId,
				mapId: run.mapId,
				revision: run.revision,
				pending: run.pending,
				currentParty: parties,
				attempts: classify(evidence).map(attempt => ({
					...attempt,
					canRelease: releasesFromVerifiedCheckpoint(evidence, attempt.id) !== null
				})),
				fingerprint: fingerprint(evidence)
			};
		},
		{ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
	);
}

type ReleaseRequest = { runId: string; attemptId: string; fingerprint: string; reason: string };

/** Administrative evacuation only. This records uncertainty and never settles the fight. */
export async function releaseUncertainMtDungeonFight(operatorId: string, request: ReleaseRequest) {
	const { runId, attemptId, fingerprint: expected } = request;
	const reason = request.reason.trim();
	if (!reason || reason.length > 500 || !/^[0-9a-f]{64}$/.test(expected))
		throw new MtDungeonFightRecoveryError('conflict');
	await assertOperator(prisma, operatorId);
	const owner = await prisma.$transaction(
		async tx =>
			(await tx.mtDungeonFightRecovery.findUnique({ where: { runId }, select: { userId: true } })) ??
			(await tx.mtDungeonRun.findUnique({ where: { id: runId }, select: { userId: true } })),
		{ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
	);
	if (!owner) throw new MtDungeonFightRecoveryError('not-found');

	for (let retry = 0; ; retry++) {
		try {
			return await withUserGameplayTransaction(
				owner.userId,
				async tx => {
					await assertOperator(tx, operatorId);
					const existing = await tx.mtDungeonFightRecovery.findUnique({ where: { runId } });
					if (existing) {
						if (
							existing.attemptId !== attemptId ||
							existing.fingerprint !== expected ||
							existing.reason !== reason ||
							existing.operatorId !== operatorId
						)
							throw new MtDungeonFightRecoveryError('conflict');
						return { status: 'already-applied' as const, runId };
					}

					const evidence = await readEvidence(tx, runId);
					const { run, attempts } = evidence;
					if (run.userId !== owner.userId || fingerprint(evidence) !== expected)
						throw new MtDungeonFightRecoveryError('conflict');
					const checkpoint = releasesFromVerifiedCheckpoint(evidence, attemptId);
					if (!checkpoint) throw new MtDungeonFightRecoveryError('unsafe-release');

					await tx.mtDungeonFightRecovery.create({
						data: {
							runId,
							attemptId,
							operatorId,
							reason,
							fingerprint: expected,
							userId: run.userId,
							leaderDinozId: run.leaderDinozId,
							dungeonId: checkpoint.dungeonId,
							tokens: attempts.map(attempt => attempt.token),
							evidence: storedJson(archiveEvidence(evidence))
						}
					});
					// The Dinoz are already at the verified overworld entrance. Preserve their state and the
					// pre-fight checkpoint, including the fact that this encounter was never confirmed.
					await saveMtDungeonProgress(tx, run, checkpoint.session, checkpoint.config);
					const removed = await tx.mtDungeonRun.deleteMany({
						where: { id: runId, userId: run.userId, leaderDinozId: run.leaderDinozId, revision: run.revision }
					});
					if (removed.count !== 1) throw new MtDungeonFightRecoveryError('conflict');
					return { status: 'applied' as const, runId };
				},
				{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
			);
		} catch (error) {
			if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !['P2034', 'P2002'].includes(error.code))
				throw error;
			if (retry >= 2) throw new MtDungeonFightRecoveryError('conflict');
		}
	}
}

export async function findArchivedMtDungeonFight(
	db: Pick<Prisma.TransactionClient, 'mtDungeonFightRecovery'>,
	identity: MtSessionIdentity,
	token: string
): Promise<{ scenarioIndex: number; status: string; mapId: string; result: Prisma.JsonValue | null } | null> {
	const archives = await db.mtDungeonFightRecovery.findMany({
		where: { ...identity, tokens: { has: token } },
		select: { runId: true, evidence: true },
		take: 2
	});
	const archive = archives.length === 1 ? archives[0] : undefined;
	if (!archive || !isJsonObject(archive.evidence) || !Array.isArray(archive.evidence.attempts)) return null;
	const attempts = archive.evidence.attempts.filter(
		attempt => isJsonObject(attempt) && attempt.runId === archive.runId && attempt.token === token
	);
	const attempt = attempts.length === 1 ? attempts[0] : undefined;
	if (
		!isJsonObject(attempt) ||
		typeof attempt.scenarioIndex !== 'number' ||
		!Number.isSafeInteger(attempt.scenarioIndex) ||
		typeof attempt.status !== 'string' ||
		typeof attempt.mapId !== 'string'
	)
		return null;
	return {
		scenarioIndex: attempt.scenarioIndex,
		status: attempt.status,
		mapId: attempt.mapId,
		result: attempt.result ?? null
	};
}
