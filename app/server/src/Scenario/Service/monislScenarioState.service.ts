import { isMbeginStage, MBEGIN_STAGE } from '@dinorpg/core/models/scenarios/data/mbeginScenario.js';
import { z } from 'zod';

import type { Prisma } from '../../../../prisma/index.js';
import { lockUserGameplayTransaction, withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { setUserScenarioProgression } from '../Controller/scenarioProgress.controller.js';

export const MONISL_SCENARIO_KEY = 'monisl';
export const MONISL_STATE_VERSION_V1 = 1;
export const MONISL_STATE_VERSION = 2;
export const MONISL_MIN_STAGE = 0;
export const MONISL_MAX_STAGE = 18;

const jsonRecordSchema = z.record(z.string(), z.json());

/** The exact v1 envelope remains readable, including arbitrary legacy namespace data. */
export const monislScenarioStateV1Schema = z
	.object({
		version: z.literal(MONISL_STATE_VERSION_V1),
		account: jsonRecordSchema,
		timers: jsonRecordSchema,
		mbegin: jsonRecordSchema,
		milestones: jsonRecordSchema,
		cuzco: jsonRecordSchema
	})
	.strict();

const timestampSchema = z.string().datetime();

const accountV2Schema = z
	.object({
		searchStartedAt: timestampSchema.optional(),
		hotpanConsumedAt: timestampSchema.optional(),
		mgard1: z.boolean().optional(),
		mgard2: z.boolean().optional(),
		msergt: z.boolean().optional()
	})
	.strict();

const timersV2Schema = z
	.object({
		mayincaStartedAt: timestampSchema.optional(),
		frutoxStartedAt: timestampSchema.optional(),
		vegetoxStartedAt: timestampSchema.optional()
	})
	.strict();

const mbeginV2Schema = z
	.object({
		startedAt: timestampSchema.optional(),
		waitTwoHoursStartedAt: timestampSchema.optional(),
		waitOneHourStartedAt: timestampSchema.optional(),
		completedAt: timestampSchema.optional(),
		xpRecipientDinozId: z.number().int().positive().optional(),
		xpAwardedAt: timestampSchema.optional()
	})
	.strict();

const milestonesV2Schema = z
	.object({
		cuzcoCompletedAt: timestampSchema.optional(),
		mainStoryCompletedAt: timestampSchema.optional(),
		island100CompletedAt: timestampSchema.optional()
	})
	.strict();

// Cuzcous event/snapshot fields are reserved until their shape is specified.
const cuzcoV2Schema = z.object({}).strict();

const mayincaV2Schema = z
	.object({
		rejectedDeliveries: z
			.array(
				z
					.object({
						proofHash: z.string().regex(/^[0-9a-f]{64}$/),
						expiresAt: timestampSchema
					})
					.strict()
			)
			.refine(entries => new Set(entries.map(entry => entry.proofHash)).size === entries.length)
	})
	.strict();

const stateNamespaces = ['account', 'timers', 'mbegin', 'milestones', 'cuzco', 'mayinca'] as const;

export const monislScenarioStatePatchSchema = z
	.object({
		account: accountV2Schema.partial().optional(),
		timers: timersV2Schema.partial().optional(),
		mbegin: mbeginV2Schema.partial().optional(),
		milestones: milestonesV2Schema.partial().optional(),
		cuzco: cuzcoV2Schema.partial().optional(),
		mayinca: mayincaV2Schema.optional()
	})
	.strict();

const stageSchema = z.number().int().min(MONISL_MIN_STAGE).max(MONISL_MAX_STAGE);

const canonicalTransitionRequestSchema = z
	.object({
		expectedStage: stageSchema,
		targetStage: stageSchema,
		parameters: z.json(),
		patch: monislScenarioStatePatchSchema
	})
	.strict()
	.superRefine((request, ctx) => {
		if (request.targetStage <= request.expectedStage) {
			ctx.addIssue({ code: 'custom', path: ['targetStage'], message: 'Transition target must be after its origin.' });
		}
		const normalizedPatch = normalizePatchForIdentity(request.patch);
		if (canonicalizeJsonValue(request.patch) !== canonicalizeJsonValue(normalizedPatch)) {
			ctx.addIssue({ code: 'custom', path: ['patch'], message: 'Transition patch is not normalized.' });
		}
	});

export const monislTransitionReceiptSchema = z
	.object({
		operationId: z.string().min(1),
		expectedStage: stageSchema,
		targetStage: stageSchema,
		requestCanonical: z.string()
	})
	.strict()
	.superRefine((receipt, ctx) => {
		if (receipt.targetStage <= receipt.expectedStage) {
			ctx.addIssue({ code: 'custom', path: ['targetStage'], message: 'Transition target must be after its origin.' });
		}
		let decoded: unknown;
		try {
			decoded = JSON.parse(receipt.requestCanonical);
		} catch {
			ctx.addIssue({ code: 'custom', path: ['requestCanonical'], message: 'Receipt request must be canonical JSON.' });
			return;
		}
		const parsed = canonicalTransitionRequestSchema.safeParse(decoded);
		if (!parsed.success) {
			ctx.addIssue({
				code: 'custom',
				path: ['requestCanonical'],
				message: 'Receipt request does not match the v2 request contract.'
			});
			return;
		}
		if (
			parsed.data.expectedStage !== receipt.expectedStage ||
			parsed.data.targetStage !== receipt.targetStage ||
			canonicalizeJsonValue(decoded) !== receipt.requestCanonical
		) {
			ctx.addIssue({
				code: 'custom',
				path: ['requestCanonical'],
				message: 'Receipt request identity is inconsistent.'
			});
		}
	});

export const monislScenarioStateV2Schema = z
	.object({
		version: z.literal(MONISL_STATE_VERSION),
		account: accountV2Schema,
		timers: timersV2Schema,
		mbegin: mbeginV2Schema,
		milestones: milestonesV2Schema,
		cuzco: cuzcoV2Schema,
		mayinca: mayincaV2Schema.optional(),
		operations: z.array(monislTransitionReceiptSchema).superRefine((operations, ctx) => {
			const seen = new Set<string>();
			for (const [index, operation] of operations.entries()) {
				if (seen.has(operation.operationId)) {
					ctx.addIssue({
						code: 'custom',
						path: [index, 'operationId'],
						message: 'Operation IDs must be unique within a scenario record.'
					});
				}
				seen.add(operation.operationId);
			}
		})
	})
	.strict();

export type MonislScenarioStateV1 = z.infer<typeof monislScenarioStateV1Schema>;
export type MonislScenarioState = z.infer<typeof monislScenarioStateV2Schema>;
export type MonislScenarioNamespace = Exclude<keyof MonislScenarioState, 'version' | 'operations'>;

export type MonislScenarioStatePatch = z.infer<typeof monislScenarioStatePatchSchema>;

export const initialMonislScenarioState: MonislScenarioState = {
	version: MONISL_STATE_VERSION,
	account: {},
	timers: {},
	mbegin: {},
	milestones: {},
	cuzco: {},
	operations: []
};

export type MbeginCoherenceFailure =
	| 'invalid-progression'
	| 'invalid-state'
	| 'missing-metadata'
	| 'premature-metadata'
	| 'invalid-date-order'
	| 'first-wait-incomplete'
	| 'second-wait-incomplete';

export type MbeginCoherenceResult =
	{ valid: true; state: MonislScenarioState } | { valid: false; reason: MbeginCoherenceFailure };

/**
 * Checks the account-level mbegin stage against its v2 timestamps without
 * mutating or repairing either source. The caller must pass an explicit clock.
 */
export function validateMbeginProgressionCoherence(
	progression: number,
	stateValue: unknown,
	now: Date
): MbeginCoherenceResult {
	if (!isMbeginStage(progression)) return { valid: false, reason: 'invalid-progression' };
	if (!Number.isFinite(now.getTime())) return { valid: false, reason: 'invalid-state' };
	const parsed = monislScenarioStateV2Schema.safeParse(stateValue);
	if (!parsed.success) return { valid: false, reason: 'invalid-state' };

	const mbegin = parsed.data.mbegin;
	const fields = [
		mbegin.startedAt,
		mbegin.waitTwoHoursStartedAt,
		mbegin.waitOneHourStartedAt,
		mbegin.completedAt,
		mbegin.xpRecipientDinozId,
		mbegin.xpAwardedAt
	];
	const present = fields.map(value => value !== undefined);
	const requires = [
		progression >= MBEGIN_STAGE.REACH_PORT,
		progression >= MBEGIN_STAGE.REQUEST_FIRST_WAIT,
		progression >= MBEGIN_STAGE.REQUEST_SECOND_WAIT,
		progression === MBEGIN_STAGE.COMPLETED,
		progression === MBEGIN_STAGE.COMPLETED,
		progression === MBEGIN_STAGE.COMPLETED
	];
	if (present.some((hasValue, index) => hasValue && !requires[index])) {
		return { valid: false, reason: 'premature-metadata' };
	}
	if (requires.some((isRequired, index) => isRequired && !present[index])) {
		return { valid: false, reason: 'missing-metadata' };
	}

	const nowMs = now.getTime();
	const timestamps = [
		mbegin.startedAt,
		mbegin.waitTwoHoursStartedAt,
		mbegin.waitOneHourStartedAt,
		mbegin.completedAt,
		mbegin.xpAwardedAt
	]
		.filter((value): value is string => value !== undefined)
		.map(Date.parse);
	if (timestamps.some(timestamp => !Number.isFinite(timestamp) || timestamp > nowMs)) {
		return { valid: false, reason: 'invalid-date-order' };
	}

	const startedAt = mbegin.startedAt ? Date.parse(mbegin.startedAt) : undefined;
	const firstWaitAt = mbegin.waitTwoHoursStartedAt ? Date.parse(mbegin.waitTwoHoursStartedAt) : undefined;
	const secondWaitAt = mbegin.waitOneHourStartedAt ? Date.parse(mbegin.waitOneHourStartedAt) : undefined;
	const completedAt = mbegin.completedAt ? Date.parse(mbegin.completedAt) : undefined;
	const xpAwardedAt = mbegin.xpAwardedAt ? Date.parse(mbegin.xpAwardedAt) : undefined;
	const twoHoursMs = 2 * 60 * 60 * 1000;
	const oneHourMs = 60 * 60 * 1000;

	if (
		(startedAt !== undefined && firstWaitAt !== undefined && firstWaitAt < startedAt) ||
		(secondWaitAt !== undefined && firstWaitAt !== undefined && secondWaitAt <= firstWaitAt + twoHoursMs)
	) {
		return { valid: false, reason: 'invalid-date-order' };
	}
	if (
		progression >= MBEGIN_STAGE.COMPLETE_FIRST_WAIT &&
		firstWaitAt !== undefined &&
		nowMs <= firstWaitAt + twoHoursMs
	) {
		return { valid: false, reason: 'first-wait-incomplete' };
	}
	if (progression >= MBEGIN_STAGE.COMPLETE_SECOND_WAIT && secondWaitAt !== undefined) {
		const secondWaitCompletedAt = completedAt ?? nowMs;
		if (secondWaitCompletedAt <= secondWaitAt + oneHourMs) {
			return { valid: false, reason: 'second-wait-incomplete' };
		}
	}
	if (completedAt !== undefined && secondWaitAt !== undefined && completedAt <= secondWaitAt + oneHourMs) {
		return { valid: false, reason: 'second-wait-incomplete' };
	}
	if (completedAt !== undefined && xpAwardedAt !== undefined && xpAwardedAt < completedAt) {
		return { valid: false, reason: 'invalid-date-order' };
	}

	return { valid: true, state: parsed.data };
}

export class MonislScenarioStateError extends Error {
	constructor(
		public readonly code:
			| 'invalid-state'
			| 'unknown-version'
			| 'legacy-state-readonly'
			| 'invalid-progression'
			| 'invalid-transition'
			| 'invalid-patch'
	) {
		super(`Monster Island scenario state: ${code}`);
		this.name = 'MonislScenarioStateError';
	}
}

export type MonislScenarioSnapshot =
	| { kind: 'missing'; exists: false; version: 2; progression: number; state: MonislScenarioState }
	| { kind: 'legacy-v1'; exists: true; version: 1; progression: number; state: MonislScenarioStateV1 }
	| { kind: 'v2'; exists: true; version: 2; progression: number; state: MonislScenarioState };

export type MonislTransitionResult =
	| { kind: 'applied'; from: number; to: number; operationId: string }
	| { kind: 'already-applied'; progression: number; operationId: string }
	| { kind: 'conflict'; progression: number; operationId: string };

export type MonislTransitionInput = {
	operationId: string;
	expectedStage: number;
	targetStage: number;
	parameters?: Prisma.JsonValue;
	patch?: MonislScenarioStatePatch;
};

function canonicalizeJsonValue(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(item => canonicalizeJsonValue(item)).join(',')}]`;
	const objectValue = value as Record<string, unknown>;
	const keys = Object.keys(objectValue).sort();
	return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalizeJsonValue(objectValue[key])}`).join(',')}}`;
}

const transitionInputSchema = z
	.object({
		operationId: z.string().min(1),
		expectedStage: z.number().int().min(MONISL_MIN_STAGE).max(MONISL_MAX_STAGE),
		targetStage: z.number().int().min(MONISL_MIN_STAGE).max(MONISL_MAX_STAGE),
		parameters: z.json().optional(),
		patch: monislScenarioStatePatchSchema.optional()
	})
	.strict();

function assertProgression(progression: number): void {
	if (!Number.isInteger(progression) || progression < MONISL_MIN_STAGE || progression > MONISL_MAX_STAGE) {
		throw new MonislScenarioStateError('invalid-progression');
	}
}

/** Validates the persisted receipt trail without assuming where a legacy history began. */
function assertReceiptHistory(state: MonislScenarioState, progression: number): void {
	assertProgression(progression);
	if (state.operations.length > progression - MONISL_MIN_STAGE) {
		throw new MonislScenarioStateError('invalid-state');
	}

	const destinations = new Set<number>();
	let previousTarget: number | undefined;
	for (const operation of state.operations) {
		if (operation.targetStage > progression || destinations.has(operation.targetStage)) {
			throw new MonislScenarioStateError('invalid-state');
		}
		if (previousTarget !== undefined && operation.expectedStage !== previousTarget) {
			throw new MonislScenarioStateError('invalid-state');
		}
		destinations.add(operation.targetStage);
		previousTarget = operation.targetStage;
	}
	if (previousTarget !== undefined && previousTarget !== progression) {
		throw new MonislScenarioStateError('invalid-state');
	}
}

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseMonislScenarioState(value: Prisma.JsonValue | null): MonislScenarioStateV1 | MonislScenarioState {
	if (value === null || !isJsonObject(value)) throw new MonislScenarioStateError('invalid-state');
	const version = value.version;
	if (version === MONISL_STATE_VERSION_V1) {
		const parsed = monislScenarioStateV1Schema.safeParse(value);
		if (!parsed.success) throw new MonislScenarioStateError('invalid-state');
		return parsed.data;
	}
	if (version === MONISL_STATE_VERSION) {
		const parsed = monislScenarioStateV2Schema.safeParse(value);
		if (!parsed.success) throw new MonislScenarioStateError('invalid-state');
		return parsed.data;
	}
	throw new MonislScenarioStateError('unknown-version');
}

function parsePatch(patch: MonislScenarioStatePatch): MonislScenarioStatePatch {
	const parsed = monislScenarioStatePatchSchema.safeParse(patch);
	if (!parsed.success) throw new MonislScenarioStateError('invalid-patch');
	for (const namespace of stateNamespaces) {
		if (Object.hasOwn(patch, namespace) && patch[namespace] === undefined) {
			throw new MonislScenarioStateError('invalid-patch');
		}
		const values = patch[namespace];
		if (values && Object.values(values).some(value => value === undefined)) {
			throw new MonislScenarioStateError('invalid-patch');
		}
	}
	return parsed.data;
}

function hasPatchValues(patch: MonislScenarioStatePatch): boolean {
	return Object.values(patch).some(namespace => namespace !== undefined && Object.keys(namespace).length > 0);
}

function mergeMonislScenarioState(state: MonislScenarioState, patch: MonislScenarioStatePatch): MonislScenarioState {
	const merged: MonislScenarioState = {
		...state,
		account: { ...state.account, ...patch.account },
		timers: { ...state.timers, ...patch.timers },
		mbegin: { ...state.mbegin, ...patch.mbegin },
		milestones: { ...state.milestones, ...patch.milestones },
		cuzco: { ...state.cuzco, ...patch.cuzco },
		...(patch.mayinca && { mayinca: patch.mayinca })
	};
	const parsed = monislScenarioStateV2Schema.safeParse(merged);
	if (!parsed.success) throw new MonislScenarioStateError('invalid-state');
	return parsed.data;
}

/** Stable JSON encoding: object keys are sorted recursively; array order remains significant. */
export function canonicalizeMonislJson(value: Prisma.JsonValue): string {
	return canonicalizeJsonValue(value);
}

function normalizePatchForIdentity(patch: MonislScenarioStatePatch): Prisma.JsonObject {
	const normalized: Record<string, Prisma.JsonValue> = {};
	for (const namespace of stateNamespaces) {
		const values = patch[namespace];
		if (values && Object.keys(values).length > 0) normalized[namespace] = values as Prisma.JsonObject;
	}
	return normalized;
}

/** Pure read. A v1 row is returned intact and explicitly marked as read-only legacy data. */
export async function readMonislScenarioState(
	tx: Prisma.TransactionClient,
	userId: string
): Promise<MonislScenarioSnapshot> {
	const row = await tx.userScenario.findUnique({
		where: { scenarioKey_userId: { scenarioKey: MONISL_SCENARIO_KEY, userId } },
		select: { progression: true, state: true }
	});
	if (!row)
		return {
			kind: 'missing',
			exists: false,
			version: MONISL_STATE_VERSION,
			progression: 0,
			state: initialMonislScenarioState
		};
	assertProgression(row.progression);
	const state = parseMonislScenarioState(row.state);
	if (state.version === MONISL_STATE_VERSION_V1) {
		return { kind: 'legacy-v1', exists: true, version: MONISL_STATE_VERSION_V1, progression: row.progression, state };
	}
	assertReceiptHistory(state, row.progression);
	return { kind: 'v2', exists: true, version: MONISL_STATE_VERSION, progression: row.progression, state };
}

async function writeV2State(
	tx: Prisma.TransactionClient,
	userId: string,
	progression: number,
	state: MonislScenarioState
): Promise<void> {
	assertReceiptHistory(state, progression);
	await setUserScenarioProgression(tx, {
		userId,
		scenarioKey: MONISL_SCENARIO_KEY,
		progression,
		state: state as Prisma.InputJsonValue
	});
}

function requireV2(
	snapshot: MonislScenarioSnapshot
): asserts snapshot is Extract<MonislScenarioSnapshot, { kind: 'missing' | 'v2' }> {
	if (snapshot.kind === 'legacy-v1') throw new MonislScenarioStateError('legacy-state-readonly');
}

/** The method acquires the account lock before reading or writing, even when called directly. */
export async function patchMonislScenarioStateTx(
	tx: Prisma.TransactionClient,
	userId: string,
	patch: MonislScenarioStatePatch,
	options: { preserveUpdatedAt?: true } = {}
): Promise<MonislScenarioSnapshot> {
	await lockUserGameplayTransaction(tx, userId);
	const parsedPatch = parsePatch(patch);
	const current = await readMonislScenarioState(tx, userId);
	requireV2(current);
	if (!hasPatchValues(parsedPatch)) return current;
	const nextState = mergeMonislScenarioState(current.state, parsedPatch);
	if (options.preserveUpdatedAt && current.exists) {
		assertReceiptHistory(nextState, current.progression);
		const where = { scenarioKey_userId: { scenarioKey: MONISL_SCENARIO_KEY, userId } };
		const { updatedAt } = await tx.userScenario.findUniqueOrThrow({ where, select: { updatedAt: true } });
		await tx.userScenario.update({ where, data: { state: nextState as Prisma.InputJsonValue, updatedAt } });
	} else {
		await writeV2State(tx, userId, current.progression, nextState);
	}
	return {
		kind: 'v2',
		exists: true,
		version: MONISL_STATE_VERSION,
		progression: current.progression,
		state: nextState
	};
}

/** Locked convenience entry point for callers without an existing transaction. */
export async function patchMonislScenarioState(
	userId: string,
	patch: MonislScenarioStatePatch
): Promise<MonislScenarioSnapshot> {
	return withMonislScenarioTransaction(userId, tx => patchMonislScenarioStateTx(tx, userId, patch));
}

/**
 * Applies a new transition or recognizes only an exact receipt match.
 * The lock, progression, patch and receipt share this transaction.
 */
export async function transitionMonislScenarioTx(
	tx: Prisma.TransactionClient,
	userId: string,
	input: MonislTransitionInput
): Promise<MonislTransitionResult> {
	await lockUserGameplayTransaction(tx, userId);
	const parsedInput = transitionInputSchema.safeParse(input);
	if (!parsedInput.success) {
		if (
			!Number.isInteger(input.expectedStage) ||
			input.expectedStage < MONISL_MIN_STAGE ||
			input.expectedStage > MONISL_MAX_STAGE ||
			!Number.isInteger(input.targetStage) ||
			input.targetStage < MONISL_MIN_STAGE ||
			input.targetStage > MONISL_MAX_STAGE
		) {
			throw new MonislScenarioStateError('invalid-progression');
		}
		throw new MonislScenarioStateError('invalid-transition');
	}
	const command = parsedInput.data;
	const patch = parsePatch(command.patch ?? {});
	const parameters = command.parameters ?? null;
	const normalizedPatch = normalizePatchForIdentity(patch);
	const requestCanonical = canonicalizeMonislJson({
		expectedStage: command.expectedStage,
		targetStage: command.targetStage,
		parameters,
		patch: normalizedPatch
	});
	const current = await readMonislScenarioState(tx, userId);
	requireV2(current);

	const priorReceipt = current.state.operations.find(operation => operation.operationId === command.operationId);
	if (priorReceipt) {
		if (
			priorReceipt.expectedStage === command.expectedStage &&
			priorReceipt.targetStage === command.targetStage &&
			priorReceipt.requestCanonical === requestCanonical
		) {
			return {
				kind: 'already-applied',
				progression: current.progression,
				operationId: command.operationId
			};
		}
		return { kind: 'conflict', progression: current.progression, operationId: command.operationId };
	}

	if (command.targetStage <= command.expectedStage) throw new MonislScenarioStateError('invalid-transition');
	if (current.progression !== command.expectedStage) {
		return { kind: 'conflict', progression: current.progression, operationId: command.operationId };
	}

	const nextState = mergeMonislScenarioState(current.state, patch);
	const receipt = {
		operationId: command.operationId,
		expectedStage: command.expectedStage,
		targetStage: command.targetStage,
		requestCanonical
	};
	const withReceipt = monislScenarioStateV2Schema.safeParse({
		...nextState,
		operations: [...nextState.operations, receipt]
	});
	if (!withReceipt.success) throw new MonislScenarioStateError('invalid-state');
	await writeV2State(tx, userId, command.targetStage, withReceipt.data);
	return {
		kind: 'applied',
		from: command.expectedStage,
		to: command.targetStage,
		operationId: command.operationId
	};
}

/** Locked convenience entry point for a transition without additional writes. */
export async function transitionMonislScenario(
	userId: string,
	input: MonislTransitionInput
): Promise<MonislTransitionResult> {
	return withMonislScenarioTransaction(userId, tx => transitionMonislScenarioTx(tx, userId, input));
}

/** Entry point for future operations that must combine auxiliary writes atomically. */
export async function withMonislScenarioTransaction<T>(
	userId: string,
	callback: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
	return withUserGameplayTransaction(userId, callback);
}
