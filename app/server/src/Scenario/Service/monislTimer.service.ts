import { z } from 'zod';

import type { Prisma } from '../../../../prisma/index.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import type {
	MonislScenarioSnapshot,
	MonislScenarioStatePatch,
	MonislTransitionInput,
	MonislTransitionResult
} from './monislScenarioState.service.js';
import {
	canonicalizeMonislJson,
	MonislScenarioStateError,
	monislScenarioStatePatchSchema,
	patchMonislScenarioStateTx,
	readMonislScenarioState,
	transitionMonislScenarioTx,
	withMonislScenarioTransaction
} from './monislScenarioState.service.js';

const HOUR_MS = 60 * 60 * 1_000;

export const MONISL_TIMER_DEFINITIONS = {
	mbeginFirstWait: { namespace: 'mbegin', field: 'waitTwoHoursStartedAt', durationMs: 2 * HOUR_MS },
	mbeginSecondWait: { namespace: 'mbegin', field: 'waitOneHourStartedAt', durationMs: HOUR_MS },
	mayinca: { namespace: 'timers', field: 'mayincaStartedAt', durationMs: 4 * HOUR_MS, from: 1, to: 2 },
	frutox: { namespace: 'timers', field: 'frutoxStartedAt', durationMs: 20 * HOUR_MS, from: 5, to: 6 },
	vegetox: { namespace: 'timers', field: 'vegetoxStartedAt', durationMs: 7 * HOUR_MS, from: 10, to: 11 }
} as const;

export type MonislTimerId = keyof typeof MONISL_TIMER_DEFINITIONS;
export type MonislMbeginTimerId = 'mbeginFirstWait' | 'mbeginSecondWait';
export type MonislCampaignTimerId = 'mayinca' | 'frutox' | 'vegetox';

export type MonislTimerStatus = {
	timerId: MonislTimerId;
	started: boolean;
	startedAt: string | null;
	durationMs: number;
	expiresAt: string | null;
	remainingMs: number | null;
	satisfied: boolean;
};

export type MonislMbeginTimerStartResult = { kind: 'started' | 'already-started'; startedAt: string };

const canonicalTransitionRequestSchema = z
	.object({
		expectedStage: z.number().int(),
		targetStage: z.number().int(),
		parameters: z.json(),
		patch: monislScenarioStatePatchSchema
	})
	.strict();

function requireV2(snapshot: MonislScenarioSnapshot) {
	if (snapshot.kind === 'legacy-v1') throw new MonislScenarioStateError('legacy-state-readonly');
	return snapshot.state;
}

function timerStartValue(
	snapshot: Exclude<MonislScenarioSnapshot, { kind: 'legacy-v1' }>,
	timerId: MonislTimerId
): string | undefined {
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	return definition.namespace === 'mbegin'
		? snapshot.state.mbegin[definition.field]
		: snapshot.state.timers[definition.field];
}

function setTimerPatch(timerId: MonislTimerId, startedAt: string): MonislScenarioStatePatch {
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	return definition.namespace === 'mbegin'
		? { mbegin: { [definition.field]: startedAt } }
		: { timers: { [definition.field]: startedAt } };
}

/** Pure calculation over a previously read snapshot; it performs no database operation. */
export function getMonislTimerStatus(
	snapshot: MonislScenarioSnapshot,
	timerId: MonislTimerId,
	now: Date = new Date()
): MonislTimerStatus {
	requireV2(snapshot);
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	const startedAt = timerStartValue(snapshot as Exclude<MonislScenarioSnapshot, { kind: 'legacy-v1' }>, timerId);
	const nowMs = now.getTime();
	if (!Number.isFinite(nowMs)) throw new RangeError('The supplied server time is invalid.');
	if (startedAt === undefined) {
		return {
			timerId,
			started: false,
			startedAt: null,
			durationMs: definition.durationMs,
			expiresAt: null,
			remainingMs: null,
			satisfied: false
		};
	}
	const startedMs = Date.parse(startedAt);
	if (!Number.isFinite(startedMs)) throw new MonislScenarioStateError('invalid-state');
	const expiryMs = startedMs + definition.durationMs;
	return {
		timerId,
		started: true,
		startedAt,
		durationMs: definition.durationMs,
		expiresAt: new Date(expiryMs).toISOString(),
		remainingMs: Math.max(0, expiryMs - nowMs),
		satisfied: nowMs > expiryMs
	};
}

/** Starts an mbegin wait once, without implementing or advancing the mission. */
export async function startMonislMbeginTimerTx(
	tx: Prisma.TransactionClient,
	userId: string,
	timerId: MonislMbeginTimerId,
	now: Date = new Date()
): Promise<MonislMbeginTimerStartResult> {
	if (!Number.isFinite(now.getTime())) throw new RangeError('The supplied server time is invalid.');
	await lockUserGameplayTransaction(tx, userId);
	const current = await readMonislScenarioState(tx, userId);
	const state = requireV2(current);
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	const existing = state.mbegin[definition.field];
	if (existing !== undefined) return { kind: 'already-started', startedAt: existing };

	const startedAt = now.toISOString();
	const updated = await patchMonislScenarioStateTx(tx, userId, setTimerPatch(timerId, startedAt));
	const updatedState = requireV2(updated);
	const persisted = updatedState.mbegin[definition.field];
	if (persisted !== startedAt) throw new MonislScenarioStateError('invalid-state');
	return { kind: 'started', startedAt };
}

export async function startMonislMbeginTimer(
	userId: string,
	timerId: MonislMbeginTimerId
): Promise<MonislMbeginTimerStartResult> {
	return withMonislScenarioTransaction(userId, tx => startMonislMbeginTimerTx(tx, userId, timerId));
}

function stableCampaignParameters(timerId: MonislCampaignTimerId): Prisma.JsonObject {
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	return {
		kind: 'monisl-campaign-timer-start',
		timerId,
		durationMs: definition.durationMs
	};
}

function replayPatchFromReceipt(
	receiptCanonical: string,
	timerId: MonislCampaignTimerId,
	input: Pick<MonislTransitionInput, 'expectedStage' | 'targetStage'>
): MonislScenarioStatePatch | null {
	let decoded: unknown;
	try {
		decoded = JSON.parse(receiptCanonical);
	} catch {
		throw new MonislScenarioStateError('invalid-state');
	}
	const parsed = canonicalTransitionRequestSchema.safeParse(decoded);
	if (!parsed.success) throw new MonislScenarioStateError('invalid-state');
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	if (
		parsed.data.expectedStage !== input.expectedStage ||
		parsed.data.targetStage !== input.targetStage ||
		canonicalizeMonislJson(parsed.data.parameters) !== canonicalizeMonislJson(stableCampaignParameters(timerId))
	) {
		return null;
	}
	const fieldPatch = parsed.data.patch.timers;
	if (
		Object.keys(parsed.data.patch).length !== 1 ||
		!fieldPatch ||
		Object.keys(fieldPatch).length !== 1 ||
		fieldPatch[definition.field] === undefined
	) {
		return null;
	}
	return parsed.data.patch;
}

/**
 * Starts a campaign timer as part of its approved progression transition.
 * The original timestamp is replayed from the receipt on retries, preserving exact idempotency.
 */
export async function startMonislCampaignTimerTx(
	tx: Prisma.TransactionClient,
	userId: string,
	timerId: MonislCampaignTimerId,
	input: Pick<MonislTransitionInput, 'operationId' | 'expectedStage' | 'targetStage'>,
	now: Date = new Date()
): Promise<MonislTransitionResult> {
	await lockUserGameplayTransaction(tx, userId);
	const definition = MONISL_TIMER_DEFINITIONS[timerId];
	if (input.expectedStage !== definition.from || input.targetStage !== definition.to) {
		throw new MonislScenarioStateError('invalid-transition');
	}
	const current = await readMonislScenarioState(tx, userId);
	const state = requireV2(current);
	const priorReceipt = state.operations.find(operation => operation.operationId === input.operationId);
	let patch: MonislScenarioStatePatch;
	if (priorReceipt) {
		if (priorReceipt.expectedStage !== input.expectedStage || priorReceipt.targetStage !== input.targetStage) {
			return { kind: 'conflict', progression: current.progression, operationId: input.operationId };
		}
		const replayPatch = replayPatchFromReceipt(priorReceipt.requestCanonical, timerId, input);
		if (!replayPatch) return { kind: 'conflict', progression: current.progression, operationId: input.operationId };
		const recordedStart = replayPatch.timers?.[definition.field];
		if (!recordedStart || state.timers[definition.field] !== recordedStart) {
			throw new MonislScenarioStateError('invalid-state');
		}
		patch = replayPatch;
	} else {
		if (state.timers[definition.field] !== undefined) {
			return { kind: 'conflict', progression: current.progression, operationId: input.operationId };
		}
		patch = setTimerPatch(timerId, now.toISOString());
	}

	return transitionMonislScenarioTx(tx, userId, {
		...input,
		parameters: stableCampaignParameters(timerId),
		patch
	});
}

export async function startMonislCampaignTimer(
	userId: string,
	timerId: MonislCampaignTimerId,
	input: Pick<MonislTransitionInput, 'operationId' | 'expectedStage' | 'targetStage'>
): Promise<MonislTransitionResult> {
	return withMonislScenarioTransaction(userId, tx => startMonislCampaignTimerTx(tx, userId, timerId, input));
}

/** Reads and calculates a timer in one read-only transaction. */
export async function readMonislTimerStatus(
	userId: string,
	timerId: MonislTimerId,
	now: Date = new Date()
): Promise<MonislTimerStatus> {
	return withMonislScenarioTransaction(userId, async tx => {
		const snapshot = await readMonislScenarioState(tx, userId);
		return getMonislTimerStatus(snapshot, timerId, now);
	});
}

/** Useful for callers that already own a transaction and want a single scenario-row read. */
export async function readMonislTimerStatusTx(
	tx: Prisma.TransactionClient,
	userId: string,
	timerId: MonislTimerId,
	now: Date = new Date()
): Promise<MonislTimerStatus> {
	const snapshot = await readMonislScenarioState(tx, userId);
	return getMonislTimerStatus(snapshot, timerId, now);
}
