import { isDeepStrictEqual } from 'node:util';

import { isValidMtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { isBoundMtFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';

import { type MtDungeonFightAttempt, type MtDungeonRun, Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { isMtDungeonSuspended, MONISL_PRIVATE_SEED_VERSION } from '../mtDungeonSuspension.js';
import { readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { assertOperator } from './mtDungeonFightRecovery.service.js';
import {
	type MonislEconomyFilters,
	readMonislEconomyIntegrityPage
} from './mtDungeonMonislEconomyIntegrity.service.js';
import { getMtDungeonArchive } from './mtDungeonRuntime.service.js';
import { bindsCleanPreparation } from './mtDungeonSuspendedExit.service.js';

type Query = MonislEconomyFilters & { scope: 'runs' | 'receipts' | 'recovery' | 'economy' };
type Tx = Prisma.TransactionClient;
type Reference = { attemptId?: string; receiptId?: string; dinozId?: number; relatedRunId?: string };
type Severity = 'integrity' | 'review';
type Finding = Reference & { code: string; severity: Severity };

const receiptFields = {
	attemptId: true,
	token: true,
	userId: true,
	leaderDinozId: true,
	runId: true,
	scenarioIndex: true,
	result: true
} as const satisfies Prisma.MtDungeonFightReceiptSelect;
type Receipt = Prisma.MtDungeonFightReceiptGetPayload<{ select: typeof receiptFields }>;
const attemptLinkFields = {
	id: true,
	token: true,
	runId: true,
	status: true,
	mapId: true,
	scenarioIndex: true
} as const;
type AttemptLink = Pick<MtDungeonFightAttempt, keyof typeof attemptLinkFields>;
type RunLink = Pick<MtDungeonRun, 'id' | 'userId' | 'leaderDinozId'>;

function finding(code: string, severity: Severity, reference: Reference = {}): Finding {
	return { code, severity, ...reference };
}

function jsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function checkReceipt(receipt: Receipt, linked: AttemptLink[], run?: RunLink): Finding[] {
	const issues: Finding[] = [];
	const ref = { receiptId: receipt.attemptId, attemptId: linked[0]?.id };
	const result = receipt.result;
	const returned = jsonObject(result) ? result.dungeonReturn : undefined;
	// Binding mismatches have a separate finding. Validate the format against its own numeric leader first.
	if (
		!returned ||
		!jsonObject(returned) ||
		typeof returned.leaderDinozId !== 'number' ||
		!isBoundMtFightReceipt(result, returned.leaderDinozId)
	)
		issues.push(finding('receipt-malformed', 'integrity', ref));

	// Receipt rows deliberately outlive a run and a Dinoz sale. Only compare surviving links.
	if (
		(run && (run.userId !== receipt.userId || run.leaderDinozId !== receipt.leaderDinozId || !linked.length)) ||
		linked.some(
			attempt =>
				attempt.id !== receipt.attemptId ||
				attempt.token !== receipt.token ||
				attempt.runId !== receipt.runId ||
				attempt.scenarioIndex !== receipt.scenarioIndex ||
				attempt.status !== 'COMPLETED'
		) ||
		(returned !== undefined &&
			jsonObject(returned) &&
			((typeof returned.leaderDinozId === 'number' && returned.leaderDinozId !== receipt.leaderDinozId) ||
				(typeof returned.mapId === 'string' && linked.some(attempt => attempt.mapId !== returned.mapId))))
	)
		issues.push(finding('receipt-contradictory', 'integrity', ref));
	return issues;
}

/** An exit removes attempt rows, so every surviving attempt must have a coherent durable receipt. */
export async function hasUnverifiedMtDungeonExitCombat(tx: Tx, run: RunLink & { mapId: string }): Promise<boolean> {
	const dungeonId = run.mapId.split('_', 1)[0]!;
	if (await tx.mtDungeonFightRecovery.findFirst({ where: { userId: run.userId, dungeonId }, select: { runId: true } }))
		return true;

	const attempts = await tx.mtDungeonFightAttempt.findMany({
		where: { runId: run.id },
		select: { ...attemptLinkFields, result: true }
	});
	if (attempts.some(attempt => attempt.status !== 'COMPLETED' || attempt.mapId.split('_', 1)[0] !== dungeonId))
		return true;

	const receipts = await tx.mtDungeonFightReceipt.findMany({
		where: {
			OR: [
				{ runId: run.id },
				{ attemptId: { in: attempts.map(attempt => attempt.id) } },
				{ token: { in: attempts.map(attempt => attempt.token) } }
			]
		},
		select: receiptFields
	});
	const byAttempt = new Map(attempts.map(attempt => [attempt.id, attempt]));
	const received = new Set<string>();
	for (const receipt of receipts) {
		const attempt = byAttempt.get(receipt.attemptId);
		if (
			!attempt ||
			checkReceipt(receipt, [attempt], run).length ||
			(attempt.result !== null && !isDeepStrictEqual(attempt.result, receipt.result))
		)
			return true;
		received.add(attempt.id);
	}
	return attempts.some(attempt => !received.has(attempt.id));
}

function getCheckpoint(run: MtDungeonRun) {
	const archive = getMtDungeonArchive();
	const dungeonId = /^([a-z][a-z0-9]*)_(0|[1-9][0-9]*)$/.exec(run.mapId)?.[1];
	if (!dungeonId) return null;
	try {
		const definition = archive.definition(dungeonId);
		const cfg = archive.configuration(run.mapId);
		const entrance = Object.values(placeListv2).find(place => place.name === definition.enter.place)?.placeId;
		return { definition, cfg, entrance };
	} catch {
		return null;
	}
}

function checkAttempt(attempt: MtDungeonFightAttempt, receipts: Receipt[], canVerifyPreparation: boolean): Finding[] {
	const ref = { attemptId: attempt.id };
	switch (attempt.status) {
		case 'COMPLETED':
			return receipts.length ? [] : [finding('receipt-missing', 'review', ref)];
		case 'PREPARED':
			return canVerifyPreparation && !receipts.length ? [] : [finding('prepared-unverified', 'review', ref)];
		case 'PROCESSING':
			return [finding('processing-pending', 'review', ref)];
		case 'REVIEW':
			return [finding('review-pending', 'review', ref)];
		default:
			return [finding('attempt-status-unknown', 'integrity', ref)];
	}
}

async function readRunPage(tx: Tx, { after, limit }: Query) {
	const page = await tx.mtDungeonRun.findMany({
		where: after ? { id: { gt: after } } : {},
		orderBy: { id: 'asc' },
		take: limit + 1
	});
	const rows = page.slice(0, limit);
	const runIds = rows.map(run => run.id);
	const leaderIds = rows.map(run => run.leaderDinozId);
	const party = await tx.dinoz.findMany({
		where: {
			OR: [{ id: { in: leaderIds } }, { leaderId: { in: leaderIds } }, { leader: { leaderId: { in: leaderIds } } }]
		},
		select: { id: true, userId: true, leaderId: true, placeId: true }
	});
	const relatedRuns = await tx.mtDungeonRun.findMany({
		where: {
			leaderDinozId: {
				in: [
					...new Set(party.flatMap(member => (member.leaderId === null ? [member.id] : [member.id, member.leaderId])))
				]
			}
		},
		select: { id: true, leaderDinozId: true }
	});
	const attempts = await tx.mtDungeonFightAttempt.findMany({
		where: { runId: { in: runIds } },
		orderBy: [{ revision: 'asc' }, { id: 'asc' }]
	});
	const receipts = await tx.mtDungeonFightReceipt.findMany({
		where: {
			OR: [
				{ runId: { in: runIds } },
				{ attemptId: { in: attempts.map(attempt => attempt.id) } },
				{ token: { in: attempts.map(attempt => attempt.token) } }
			]
		},
		select: receiptFields
	});
	const cleanIds = new Set(
		(
			await tx.mtDungeonFightAttempt.findMany({
				where: {
					runId: { in: runIds },
					status: 'PREPARED',
					atomicPreparationVersion: { in: [1, MONISL_PRIVATE_SEED_VERSION] },
					result: { equals: Prisma.DbNull }
				},
				select: { id: true }
			})
		).map(row => row.id)
	);
	const holds = await tx.mtDungeonFightRecovery.findMany({
		where: { userId: { in: [...new Set(rows.map(run => run.userId))] } },
		select: { runId: true, userId: true, dungeonId: true }
	});

	const entries = rows.map(run => {
		const checkpoint = getCheckpoint(run);
		const dungeonId = checkpoint?.definition.id ?? null;
		const findings: Finding[] = [];
		const root = party.find(member => member.id === run.leaderDinozId);
		const members = party.filter(member => member.id === run.leaderDinozId || member.leaderId === run.leaderDinozId);
		const followers = new Set(members.filter(member => member.id !== run.leaderDinozId).map(member => member.id));
		const relevant = new Set(members.map(member => member.id));
		if (root?.leaderId != null) relevant.add(root.leaderId);
		if (!checkpoint || checkpoint.entrance === undefined) findings.push(finding('unknown-entrance', 'integrity'));
		if (!root) findings.push(finding('leader-missing', 'integrity', { dinozId: run.leaderDinozId }));
		else if (root.leaderId !== null) findings.push(finding('leader-is-follower', 'integrity', { dinozId: root.id }));
		for (const member of members) {
			if (member.userId !== run.userId) findings.push(finding('owner-mismatch', 'integrity', { dinozId: member.id }));
			if (checkpoint?.entrance !== undefined && member.placeId !== checkpoint.entrance)
				findings.push(finding('location-mismatch', 'integrity', { dinozId: member.id }));
		}
		for (const member of party) {
			if (member.leaderId !== null && followers.has(member.leaderId))
				findings.push(finding('nested-follower', 'integrity', { dinozId: member.id }));
		}
		for (const related of relatedRuns) {
			if (related.id !== run.id && relevant.has(related.leaderDinozId))
				findings.push(
					finding('overlapping-run', 'integrity', { relatedRunId: related.id, dinozId: related.leaderDinozId })
				);
		}
		for (const hold of holds) {
			if (hold.runId === run.id || (hold.userId === run.userId && hold.dungeonId === dungeonId))
				findings.push(finding('legacy-reentry-hold', 'review', { relatedRunId: hold.runId }));
		}
		let session: ReturnType<typeof readMtDungeonRunSession> | null = null;
		if (checkpoint) {
			try {
				const parsed = readMtDungeonRunSession(run);
				if (isValidMtDungeonSession(parsed, checkpoint.cfg)) session = parsed;
			} catch {
				// Report independently of the cause and keep subsequent rows visible.
			}
			if (!session) findings.push(finding('session-malformed', 'integrity'));
		}

		const runAttempts = attempts.filter(attempt => attempt.runId === run.id);
		const attemptIds = new Set(runAttempts.map(attempt => attempt.id));
		const tokens = new Set(runAttempts.map(attempt => attempt.token));
		const runReceipts = receipts.filter(
			receipt => receipt.runId === run.id || attemptIds.has(receipt.attemptId) || tokens.has(receipt.token)
		);
		for (const attempt of runAttempts) {
			const linked = runReceipts.filter(receipt => receipt.attemptId === attempt.id || receipt.token === attempt.token);
			const canVerify =
				!!checkpoint &&
				!!session &&
				cleanIds.has(attempt.id) &&
				bindsCleanPreparation(attempt, { ...checkpoint, session });
			findings.push(...checkAttempt(attempt, linked, canVerify));
			if (attempt.status !== 'COMPLETED' && (attempt.mapId !== run.mapId || attempt.revision !== run.revision))
				findings.push(finding('attempt-binding-mismatch', 'integrity', { attemptId: attempt.id }));
		}
		for (const receipt of runReceipts) {
			const linked = runAttempts.filter(attempt => attempt.id === receipt.attemptId || attempt.token === receipt.token);
			findings.push(...checkReceipt(receipt, linked, run));
		}
		return {
			runId: run.id,
			userId: run.userId,
			leaderDinozId: run.leaderDinozId,
			mapId: run.mapId,
			revision: run.revision,
			suspended: isMtDungeonSuspended(run.mapId),
			entrancePlaceId: checkpoint?.entrance ?? null,
			memberIds: members.map(member => member.id).sort((a, b) => a - b),
			attempts: runAttempts.map(({ id, status, revision, mapId, scenarioIndex }) => ({
				attemptId: id,
				status,
				revision,
				mapId,
				scenarioIndex
			})),
			findings
		};
	});
	return { entries, nextAfter: page.length > limit ? rows.at(-1)!.id : null };
}

async function readReceiptPage(tx: Tx, { after, limit }: Query) {
	const page = await tx.mtDungeonFightReceipt.findMany({
		where: after ? { attemptId: { gt: after } } : {},
		orderBy: { attemptId: 'asc' },
		take: limit + 1,
		select: receiptFields
	});
	const rows = page.slice(0, limit);
	const attempts = await tx.mtDungeonFightAttempt.findMany({
		where: { OR: [{ id: { in: rows.map(row => row.attemptId) } }, { token: { in: rows.map(row => row.token) } }] },
		select: attemptLinkFields
	});
	const runs = await tx.mtDungeonRun.findMany({
		where: { id: { in: rows.map(row => row.runId) } },
		select: { id: true, userId: true, leaderDinozId: true }
	});
	return {
		entries: rows.map(row => ({
			receiptId: row.attemptId,
			runId: row.runId,
			userId: row.userId,
			leaderDinozId: row.leaderDinozId,
			scenarioIndex: row.scenarioIndex,
			findings: checkReceipt(
				row,
				attempts.filter(attempt => attempt.id === row.attemptId || attempt.token === row.token),
				runs.find(run => run.id === row.runId)
			)
		})),
		nextAfter: page.length > limit ? rows.at(-1)!.attemptId : null
	};
}

async function readRecoveryPage(tx: Tx, { after, limit }: Query) {
	const page = await tx.mtDungeonFightRecovery.findMany({
		where: after ? { runId: { gt: after } } : {},
		orderBy: { runId: 'asc' },
		take: limit + 1,
		select: { runId: true, userId: true, leaderDinozId: true, dungeonId: true, attemptId: true, releasedAt: true }
	});
	const rows = page.slice(0, limit);
	const live = new Set(
		(
			await tx.mtDungeonRun.findMany({
				where: { id: { in: rows.map(row => row.runId) } },
				select: { id: true }
			})
		).map(row => row.id)
	);
	return {
		entries: rows.map(row => ({
			...row,
			findings: [
				finding('legacy-reentry-hold', 'review', { attemptId: row.attemptId }),
				...(live.has(row.runId) ? [finding('archived-run-still-live', 'integrity')] : [])
			]
		})),
		nextAfter: page.length > limit ? rows.at(-1)!.runId : null
	};
}

/** Each page observes one consistent snapshot. PostgreSQL enforces that it cannot write. */
export async function listMtDungeonIntegrity(operatorId: string, query: Query) {
	return prisma.$transaction(
		async tx => {
			await tx.$executeRaw`SET TRANSACTION READ ONLY`;
			await assertOperator(tx, operatorId);
			if (query.scope === 'economy')
				return { scope: query.scope, ...(await readMonislEconomyIntegrityPage(tx, query, getMtDungeonArchive())) };
			const read = { runs: readRunPage, receipts: readReceiptPage, recovery: readRecoveryPage }[query.scope];
			return { scope: query.scope, ...(await read(tx, query)) };
		},
		{ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
	);
}
