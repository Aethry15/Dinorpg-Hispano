import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import {
	canonicalizeMonislJson,
	initialMonislScenarioState,
	MONISL_SCENARIO_KEY,
	MONISL_STATE_VERSION,
	MONISL_STATE_VERSION_V1,
	MonislScenarioStateError,
	monislScenarioStateV1Schema,
	parseMonislScenarioState,
	patchMonislScenarioState,
	patchMonislScenarioStateTx,
	readMonislScenarioState,
	transitionMonislScenario,
	transitionMonislScenarioTx,
	validateMbeginProgressionCoherence
} from '../../src/Scenario/Service/monislScenarioState.service.js';

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { $transaction: vi.fn() } }));

vi.mock('../../src/prisma.js', () => ({ prisma: prismaMock }));

beforeEach(() => {
	prismaMock.$transaction.mockReset();
});

type ScenarioRow = { progression: number; state: Prisma.JsonValue | null } | null;
type ScenarioUpsertArgs = {
	create: Record<string, unknown>;
	update: Record<string, unknown>;
};

function makeTx(initialRow: ScenarioRow = null) {
	let row = initialRow;
	const events: string[] = [];
	const findUnique = vi.fn(async () => {
		events.push('read');
		return row;
	});
	const upsert = vi.fn(async (args: ScenarioUpsertArgs) => {
		events.push('write');
		if (!row) {
			row = args.create as unknown as NonNullable<ScenarioRow>;
		} else {
			row = { ...row, ...(args.update as Partial<NonNullable<ScenarioRow>>) };
		}
		return row;
	});
	const executeRaw = vi.fn(async (_strings: TemplateStringsArray, _lockKey: string) => {
		events.push('lock');
		return 1;
	});
	return {
		tx: { userScenario: { findUnique, upsert }, $executeRaw: executeRaw } as unknown as Prisma.TransactionClient,
		findUnique,
		upsert,
		executeRaw,
		events,
		get row() {
			return row;
		}
	};
}

function v1State(overrides: Record<string, unknown> = {}) {
	return {
		version: MONISL_STATE_VERSION_V1,
		account: {},
		timers: {},
		mbegin: {},
		milestones: {},
		cuzco: {},
		...overrides
	};
}

function v2Row(progression: number, state = initialMonislScenarioState): ScenarioRow {
	return { progression, state: state as unknown as Prisma.JsonValue };
}

const transition = (
	operationId: string,
	expectedStage: number,
	targetStage: number,
	parameters?: Prisma.JsonValue,
	patch: Record<string, unknown> = {}
) => ({ operationId, expectedStage, targetStage, ...(parameters !== undefined ? { parameters } : {}), patch });

function receipt(operationId: string, expectedStage: number, targetStage: number) {
	const requestCanonical = canonicalizeMonislJson({
		expectedStage,
		targetStage,
		parameters: null,
		patch: {}
	} as Prisma.JsonValue);
	return { operationId, expectedStage, targetStage, requestCanonical };
}

describe('Monster Island scenario state versioning', () => {
	it('reads a missing record as initial v2 without creating it', async () => {
		const db = makeTx();
		await expect(readMonislScenarioState(db.tx, 'user-1')).resolves.toEqual({
			kind: 'missing',
			exists: false,
			version: MONISL_STATE_VERSION,
			progression: 0,
			state: initialMonislScenarioState
		});
		expect(db.findUnique).toHaveBeenCalledOnce();
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('reads a v2 record without writing it', async () => {
		const state = { ...initialMonislScenarioState, account: { mgard1: true } };
		const db = makeTx(v2Row(6, state));
		await expect(readMonislScenarioState(db.tx, 'user-1')).resolves.toEqual({
			kind: 'v2',
			exists: true,
			version: 2,
			progression: 6,
			state
		});
		expect(db.upsert).not.toHaveBeenCalled();
		expect(db.executeRaw).not.toHaveBeenCalled();
	});

	it('reads and preserves v1 nested unknown fields without converting them', async () => {
		const legacy = v1State({
			account: { oldFlag: { nested: [null, 7, { retained: true }] } },
			timers: { legacyClock: 'opaque' }
		});
		const parsed = parseMonislScenarioState(legacy as Prisma.JsonValue);
		expect(monislScenarioStateV1Schema.safeParse(parsed).success).toBe(true);
		const db = makeTx({ progression: 9, state: legacy as Prisma.JsonValue });
		await expect(readMonislScenarioState(db.tx, 'user-1')).resolves.toEqual({
			kind: 'legacy-v1',
			exists: true,
			version: 1,
			progression: 9,
			state: legacy
		});
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('rejects ordinary v1 patches without converting or overwriting the record', async () => {
		const legacy = v1State({ account: { legacyData: { keep: true } } });
		const db = makeTx({ progression: 4, state: legacy as Prisma.JsonValue });
		await expect(patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: true } })).rejects.toMatchObject({
			code: 'legacy-state-readonly'
		});
		expect(db.events.slice(0, 2)).toEqual(['lock', 'read']);
		expect(db.upsert).not.toHaveBeenCalled();
		expect(db.row?.state).toEqual(legacy);
	});

	it('rejects transitions against v1 without converting or writing', async () => {
		const db = makeTx({ progression: 2, state: v1State() as Prisma.JsonValue });
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('legacy-write', 2, 3))).rejects.toMatchObject({
			code: 'legacy-state-readonly'
		});
		expect(db.upsert).not.toHaveBeenCalled();
	});
});

describe('Monster Island v2 contract', () => {
	it('rejects unknown versions and malformed v1/v2 envelopes', () => {
		expect(() => parseMonislScenarioState({ ...initialMonislScenarioState, version: 3 } as Prisma.JsonValue)).toThrow(
			MonislScenarioStateError
		);
		expect(() => parseMonislScenarioState({ ...initialMonislScenarioState, extra: true } as Prisma.JsonValue)).toThrow(
			MonislScenarioStateError
		);
		expect(() => parseMonislScenarioState(null)).toThrow(MonislScenarioStateError);
		expect(() => parseMonislScenarioState(v1State({ account: null }) as Prisma.JsonValue)).toThrow(
			MonislScenarioStateError
		);
	});

	it('rejects unknown internal keys, invalid types, nulls and invalid timestamps in v2', () => {
		expect(() =>
			parseMonislScenarioState({ ...initialMonislScenarioState, account: { future: true } } as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
		expect(() =>
			parseMonislScenarioState({ ...initialMonislScenarioState, account: { mgard1: 'yes' } } as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
		expect(() =>
			parseMonislScenarioState({ ...initialMonislScenarioState, account: { mgard1: null } } as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
		expect(() =>
			parseMonislScenarioState({
				...initialMonislScenarioState,
				timers: { mayincaStartedAt: 'tomorrow' }
			} as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
	});

	it('does not overwrite an existing v2 record when its persisted state is invalid', async () => {
		const invalidState = { ...initialMonislScenarioState, timers: { mayincaStartedAt: 'not-a-date' } };
		const db = makeTx({ progression: 4, state: invalidState as unknown as Prisma.JsonValue });

		await expect(patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: true } })).rejects.toMatchObject({
			code: 'invalid-state'
		});
		expect(db.upsert).not.toHaveBeenCalled();
		expect(db.row?.state).toEqual(invalidState);
	});

	it('rejects invalid and duplicated operation receipts', () => {
		const receipt = { operationId: 'op-1', expectedStage: 1, targetStage: 2, requestCanonical: '{}' };
		expect(() =>
			parseMonislScenarioState({
				...initialMonislScenarioState,
				operations: [{ ...receipt, extra: true }]
			} as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
		expect(() =>
			parseMonislScenarioState({ ...initialMonislScenarioState, operations: [receipt, receipt] } as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
	});

	it('rejects receipts whose destination exceeds persisted progression on read', async () => {
		const state = { ...initialMonislScenarioState, operations: [receipt('future', 2, 4)] };
		const db = makeTx(v2Row(3, state));

		await expect(readMonislScenarioState(db.tx, 'user-1')).rejects.toMatchObject({ code: 'invalid-state' });
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('rejects duplicate destinations even when operation IDs differ', async () => {
		const state = {
			...initialMonislScenarioState,
			operations: [receipt('first', 5, 8), receipt('second', 6, 8)]
		};
		const db = makeTx(v2Row(8, state));

		await expect(readMonislScenarioState(db.tx, 'user-1')).rejects.toMatchObject({ code: 'invalid-state' });
	});

	it('rejects incompatible receipt paths without requiring the first receipt to start at zero', async () => {
		const validNonZeroHistory = {
			...initialMonislScenarioState,
			operations: [receipt('jump-a', 5, 8), receipt('jump-b', 8, 11)]
		};
		await expect(readMonislScenarioState(makeTx(v2Row(11, validNonZeroHistory)).tx, 'user-1')).resolves.toMatchObject({
			kind: 'v2',
			progression: 11
		});

		const incompatibleHistory = {
			...initialMonislScenarioState,
			operations: [receipt('jump-a', 5, 8), receipt('jump-b', 9, 11)]
		};
		await expect(readMonislScenarioState(makeTx(v2Row(11, incompatibleHistory)).tx, 'user-1')).rejects.toMatchObject({
			code: 'invalid-state'
		});

		const historyBehindProgression = {
			...initialMonislScenarioState,
			operations: [receipt('older-only', 5, 8)]
		};
		await expect(
			readMonislScenarioState(makeTx(v2Row(9, historyBehindProgression)).tx, 'user-1')
		).rejects.toMatchObject({
			code: 'invalid-state'
		});
	});

	it('does not recognize an incoherent receipt as already applied and performs no write', async () => {
		const validWrite = makeTx(v2Row(1));
		const applied = transition('receipt-now-ahead', 1, 3);
		await transitionMonislScenarioTx(validWrite.tx, 'user-1', applied);
		const incoherent = makeTx({ progression: 2, state: validWrite.row?.state ?? null });

		await expect(transitionMonislScenarioTx(incoherent.tx, 'user-1', applied)).rejects.toMatchObject({
			code: 'invalid-state'
		});
		expect(incoherent.upsert).not.toHaveBeenCalled();
	});

	it('does not duplicate the narrative stage in JSON', () => {
		expect(() =>
			parseMonislScenarioState({ ...initialMonislScenarioState, progression: 3 } as Prisma.JsonValue)
		).toThrow(MonislScenarioStateError);
	});

	it('canonicalizes object keys recursively but preserves array order', () => {
		const first = { z: [{ b: 2, a: 1 }], a: true } as Prisma.JsonValue;
		const reordered = { a: true, z: [{ a: 1, b: 2 }] } as Prisma.JsonValue;
		expect(canonicalizeMonislJson(first)).toBe(canonicalizeMonislJson(reordered));
		expect(canonicalizeMonislJson([1, 2] as Prisma.JsonValue)).not.toBe(
			canonicalizeMonislJson([2, 1] as Prisma.JsonValue)
		);
	});
});

describe('Monster Island v2 updates and transitions', () => {
	it('preserves sibling properties and namespaces during a partial patch', async () => {
		const state = { ...initialMonislScenarioState, account: { mgard1: false, mgard2: true } };
		const db = makeTx(v2Row(5, state));
		const result = await patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: true } });
		expect(result).toMatchObject({ kind: 'v2', progression: 5, state: { account: { mgard1: true, mgard2: true } } });
		expect(result.state.timers).toEqual({});
		expect(db.events.slice(0, 3)).toEqual(['lock', 'read', 'write']);
	});

	it('treats omitted values as unchanged and empty patches as no-write', async () => {
		const db = makeTx(v2Row(5, { ...initialMonislScenarioState, account: { mgard1: true } }));
		const result = await patchMonislScenarioStateTx(db.tx, 'user-1', {});
		expect(result.state.account).toEqual({ mgard1: true });
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('rejects patching unknown fields and the protected operations ledger', async () => {
		const db = makeTx(v2Row(2));
		await expect(
			patchMonislScenarioStateTx(db.tx, 'user-1', { account: { invented: true } } as never)
		).rejects.toMatchObject({ code: 'invalid-patch' });
		await expect(patchMonislScenarioStateTx(db.tx, 'user-1', { operations: [] } as never)).rejects.toMatchObject({
			code: 'invalid-patch'
		});
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('rejects explicit undefined patch values instead of treating them as JSON', async () => {
		const db = makeTx(v2Row(2));
		await expect(
			patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: undefined } } as never)
		).rejects.toMatchObject({ code: 'invalid-patch' });
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('rejects explicitly undefined namespaces while allowing namespaces to be omitted', async () => {
		const undefinedPatches = [
			{ account: undefined },
			{ timers: undefined },
			{ mbegin: undefined },
			{ milestones: undefined },
			{ cuzco: undefined }
		];
		for (const patch of undefinedPatches) {
			await expect(patchMonislScenarioStateTx(makeTx(v2Row(2)).tx, 'user-1', patch as never)).rejects.toMatchObject({
				code: 'invalid-patch'
			});
		}

		const db = makeTx(v2Row(2));
		await expect(patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: true } })).resolves.toMatchObject({
			kind: 'v2',
			state: { account: { mgard1: true } }
		});
	});

	it('applies a new transition, state patch and receipt in one transaction client', async () => {
		const db = makeTx(v2Row(2));
		const result = await transitionMonislScenarioTx(
			db.tx,
			'user-1',
			transition('grotox-death-1', 2, 3, { fightId: 'fight-8' }, { account: { mgard1: true } })
		);
		expect(result).toEqual({ kind: 'applied', from: 2, to: 3, operationId: 'grotox-death-1' });
		expect(db.row?.progression).toBe(3);
		expect((db.row?.state as { operations: unknown[] }).operations).toHaveLength(1);
		expect(db.events.slice(0, 3)).toEqual(['lock', 'read', 'write']);
	});

	it('recognizes an exact repeated operation without writing again', async () => {
		const db = makeTx(v2Row(2));
		const input = transition('op-repeat', 2, 3, { a: 1, b: 2 }, { account: { mgard1: true } });
		await transitionMonislScenarioTx(db.tx, 'user-1', input);
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', input)).resolves.toEqual({
			kind: 'already-applied',
			progression: 3,
			operationId: 'op-repeat'
		});
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('recognizes an exact operation again after later narrative advancement', async () => {
		const db = makeTx(v2Row(2));
		const original = transition('op-2-to-3', 2, 3, null, { account: { mgard1: true } });
		await transitionMonislScenarioTx(db.tx, 'user-1', original);
		await transitionMonislScenarioTx(db.tx, 'user-1', transition('op-3-to-4', 3, 4));
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', original)).resolves.toMatchObject({
			kind: 'already-applied',
			progression: 4,
			operationId: 'op-2-to-3'
		});
		expect(db.row?.progression).toBe(4);
		expect(db.upsert).toHaveBeenCalledTimes(2);
	});

	it('returns conflict when 1-to-3 is requested after distinct 1-to-2 and 2-to-3 operations', async () => {
		const db = makeTx(v2Row(1));
		await transitionMonislScenarioTx(db.tx, 'user-1', transition('step-1-2', 1, 2));
		await transitionMonislScenarioTx(db.tx, 'user-1', transition('step-2-3', 2, 3));
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('skip-1-3', 1, 3))).resolves.toEqual({
			kind: 'conflict',
			progression: 3,
			operationId: 'skip-1-3'
		});
		expect(db.upsert).toHaveBeenCalledTimes(2);
	});

	it('returns conflict for a different operation that shares an already-reached destination', async () => {
		const db = makeTx(v2Row(2));
		await transitionMonislScenarioTx(db.tx, 'user-1', transition('first', 2, 3));
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('different-id', 2, 3))).resolves.toEqual({
			kind: 'conflict',
			progression: 3,
			operationId: 'different-id'
		});
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('returns conflict when an operation ID is reused with a different origin or destination', async () => {
		const db = makeTx(v2Row(2));
		await transitionMonislScenarioTx(db.tx, 'user-1', transition('reuse', 2, 3));
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('reuse', 1, 3))).resolves.toMatchObject({
			kind: 'conflict',
			operationId: 'reuse'
		});
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('reuse', 2, 4))).resolves.toMatchObject({
			kind: 'conflict',
			operationId: 'reuse'
		});
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('returns conflict when an operation ID is reused with changed parameters or auxiliary patch', async () => {
		const db = makeTx(v2Row(2));
		await transitionMonislScenarioStateForTest(
			db.tx,
			'user-1',
			transition('reuse-payload', 2, 3, { value: 1 }, { account: { mgard1: true } })
		);
		await expect(
			transitionMonislScenarioStateForTest(
				db.tx,
				'user-1',
				transition('reuse-payload', 2, 3, { value: 2 }, { account: { mgard1: true } })
			)
		).resolves.toMatchObject({ kind: 'conflict' });
		await expect(
			transitionMonislScenarioStateForTest(
				db.tx,
				'user-1',
				transition('reuse-payload', 2, 3, { value: 1 }, { account: { mgard1: false } })
			)
		).resolves.toMatchObject({ kind: 'conflict' });
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('treats reordered object properties as the same operation parameters', async () => {
		const db = makeTx(v2Row(2));
		await transitionMonislScenarioStateForTest(
			db.tx,
			'user-1',
			transition('canonical', 2, 3, { outer: { z: 1, a: 2 }, b: true }, { account: { mgard1: true, mgard2: false } })
		);
		await expect(
			transitionMonislScenarioStateForTest(
				db.tx,
				'user-1',
				transition('canonical', 2, 3, { b: true, outer: { a: 2, z: 1 } }, { account: { mgard2: false, mgard1: true } })
			)
		).resolves.toMatchObject({ kind: 'already-applied' });
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('does not equate reordered arrays because array order is meaningful', async () => {
		const db = makeTx(v2Row(2));
		await transitionMonislScenarioStateForTest(db.tx, 'user-1', transition('array-order', 2, 3, [1, 2]));
		await expect(
			transitionMonislScenarioStateForTest(db.tx, 'user-1', transition('array-order', 2, 3, [2, 1]))
		).resolves.toMatchObject({
			kind: 'conflict'
		});
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('returns conflict without writes for an incorrect expected stage', async () => {
		const db = makeTx(v2Row(4));
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('stale', 2, 3))).resolves.toEqual({
			kind: 'conflict',
			progression: 4,
			operationId: 'stale'
		});
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('rejects invalid stages, backward transitions and transitions to the same stage', async () => {
		const db = makeTx(v2Row(2));
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('too-low', -1, 1))).rejects.toMatchObject({
			code: 'invalid-progression'
		});
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('too-high', 2, 19))).rejects.toMatchObject({
			code: 'invalid-progression'
		});
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('fraction', 1.5, 2))).rejects.toMatchObject({
			code: 'invalid-progression'
		});
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('backward', 2, 1))).rejects.toMatchObject({
			code: 'invalid-transition'
		});
		await expect(transitionMonislScenarioTx(db.tx, 'user-1', transition('same', 2, 2))).rejects.toMatchObject({
			code: 'invalid-transition'
		});
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('acquires the account lock before reading and writing through public Tx methods', async () => {
		const db = makeTx(v2Row(2));
		await patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: true } });
		expect(db.events.slice(0, 3)).toEqual(['lock', 'read', 'write']);
		expect(db.executeRaw.mock.calls[0]?.[1]).toBe('gameplay:user-1');
	});

	it('protects both public convenience write routes with one account lock', async () => {
		const patchDb = makeTx(v2Row(1));
		prismaMock.$transaction.mockImplementation(async callback => callback(patchDb.tx));
		await patchMonislScenarioState('user-1', { account: { mgard1: true } });
		expect(patchDb.events).toEqual(['lock', 'read', 'write']);
		expect(patchDb.executeRaw).toHaveBeenCalledOnce();

		const transitionDb = makeTx(v2Row(1));
		prismaMock.$transaction.mockImplementation(async callback => callback(transitionDb.tx));
		await expect(transitionMonislScenario('user-1', transition('public-transition', 1, 2))).resolves.toMatchObject({
			kind: 'applied'
		});
		expect(transitionDb.events).toEqual(['lock', 'read', 'write']);
		expect(transitionDb.executeRaw).toHaveBeenCalledOnce();
	});

	it('writes only UserScenario and keeps progression as the stage authority', async () => {
		const db = makeTx(v2Row(5));
		const result = await patchMonislScenarioStateTx(db.tx, 'user-1', { account: { mgard1: true } });
		expect(result.progression).toBe(5);
		expect(db.upsert).toHaveBeenCalledOnce();
		expect(db.row?.progression).toBe(5);
	});
});

async function transitionMonislScenarioStateForTest(
	tx: Prisma.TransactionClient,
	userId: string,
	input: ReturnType<typeof transition>
) {
	return transitionMonislScenarioTx(tx, userId, input as never);
}

describe('mbegin progression and v2 metadata coherence', () => {
	const at = (overrides: Record<string, string | number> = {}) => ({
		...initialMonislScenarioState,
		mbegin: overrides
	});
	const now = new Date('2026-01-01T04:00:00.002Z');

	it('accepts stage zero only with empty mbegin metadata and requires start time from stage one', () => {
		expect(validateMbeginProgressionCoherence(0, at(), now)).toMatchObject({ valid: true });
		expect(validateMbeginProgressionCoherence(0, at({ startedAt: '2026-01-01T00:00:00.000Z' }), now)).toMatchObject({
			valid: false,
			reason: 'premature-metadata'
		});
		expect(validateMbeginProgressionCoherence(1, at(), now)).toMatchObject({
			valid: false,
			reason: 'missing-metadata'
		});
		expect(validateMbeginProgressionCoherence(1, at({ startedAt: '2026-01-01T00:00:00.000Z' }), now)).toMatchObject({
			valid: true
		});
	});

	it('enforces timer fields at the approved stage ranges and rejects partial completion metadata', () => {
		const startedAt = '2026-01-01T00:00:00.000Z';
		const firstWait = '2026-01-01T00:00:00.000Z';
		const secondWait = '2026-01-01T02:00:00.001Z';
		expect(
			validateMbeginProgressionCoherence(4, at({ startedAt, waitTwoHoursStartedAt: firstWait }), now)
		).toMatchObject({
			valid: false,
			reason: 'premature-metadata'
		});
		expect(
			validateMbeginProgressionCoherence(5, at({ startedAt, waitTwoHoursStartedAt: firstWait }), now)
		).toMatchObject({ valid: true });
		expect(
			validateMbeginProgressionCoherence(7, at({ startedAt, waitTwoHoursStartedAt: firstWait }), now)
		).toMatchObject({
			valid: false,
			reason: 'missing-metadata'
		});
		expect(
			validateMbeginProgressionCoherence(
				7,
				at({ startedAt, waitTwoHoursStartedAt: firstWait, waitOneHourStartedAt: secondWait }),
				now
			)
		).toMatchObject({ valid: true });
		expect(
			validateMbeginProgressionCoherence(
				12,
				at({
					startedAt,
					waitTwoHoursStartedAt: firstWait,
					waitOneHourStartedAt: secondWait,
					completedAt: '2026-01-01T04:00:00Z'
				}),
				now
			)
		).toMatchObject({ valid: false, reason: 'premature-metadata' });
	});

	it('uses strict expiry for completed waits and accepts the next millisecond', () => {
		const fields = { startedAt: '2026-01-01T00:00:00Z', waitTwoHoursStartedAt: '2026-01-01T00:00:00Z' };
		expect(validateMbeginProgressionCoherence(6, at(fields), new Date('2026-01-01T02:00:00Z'))).toMatchObject({
			valid: false,
			reason: 'first-wait-incomplete'
		});
		expect(validateMbeginProgressionCoherence(6, at(fields), new Date('2026-01-01T02:00:00.001Z'))).toMatchObject({
			valid: true
		});
		const both = { ...fields, waitOneHourStartedAt: '2026-01-01T02:00:00.001Z' };
		expect(validateMbeginProgressionCoherence(8, at(both), new Date('2026-01-01T03:00:00.001Z'))).toMatchObject({
			valid: false,
			reason: 'second-wait-incomplete'
		});
		expect(validateMbeginProgressionCoherence(8, at(both), new Date('2026-01-01T03:00:00.002Z'))).toMatchObject({
			valid: true
		});
	});

	it('requires ordered timers and complete terminal closure fields', () => {
		const startedAt = '2026-01-01T00:00:00Z';
		const firstWait = '2026-01-01T00:00:00Z';
		expect(
			validateMbeginProgressionCoherence(
				7,
				at({ startedAt, waitTwoHoursStartedAt: firstWait, waitOneHourStartedAt: '2026-01-01T02:00:00Z' }),
				now
			)
		).toMatchObject({ valid: false, reason: 'invalid-date-order' });
		expect(validateMbeginProgressionCoherence(13, at({ startedAt }), now)).toMatchObject({
			valid: false,
			reason: 'missing-metadata'
		});
		const completed = {
			startedAt,
			waitTwoHoursStartedAt: firstWait,
			waitOneHourStartedAt: '2026-01-01T02:00:00.001Z',
			completedAt: '2026-01-01T03:00:00.002Z',
			xpRecipientDinozId: 17,
			xpAwardedAt: '2026-01-01T03:00:00.002Z'
		};
		expect(validateMbeginProgressionCoherence(13, at(completed), now)).toMatchObject({ valid: true });
		expect(
			validateMbeginProgressionCoherence(13, at({ ...completed, xpAwardedAt: '2026-01-01T03:00:00.001Z' }), now)
		).toMatchObject({ valid: false, reason: 'invalid-date-order' });
	});

	it('rejects invalid date shapes, future dates, and unknown progression values without repairing data', () => {
		expect(validateMbeginProgressionCoherence(1, at({ startedAt: 'not-a-date' }), now)).toMatchObject({
			valid: false,
			reason: 'invalid-state'
		});
		expect(validateMbeginProgressionCoherence(1, at({ startedAt: '2027-01-01T00:00:00Z' }), now)).toMatchObject({
			valid: false,
			reason: 'invalid-date-order'
		});
		expect(validateMbeginProgressionCoherence(14, at(), now)).toMatchObject({
			valid: false,
			reason: 'invalid-progression'
		});
	});
});
