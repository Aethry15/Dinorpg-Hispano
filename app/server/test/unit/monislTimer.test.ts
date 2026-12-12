import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import {
	initialMonislScenarioState,
	MONISL_STATE_VERSION_V1,
	type MonislScenarioSnapshot,
	MonislScenarioStateError,
	readMonislScenarioState,
	transitionMonislScenarioTx
} from '../../src/Scenario/Service/monislScenarioState.service.js';
import {
	getMonislTimerStatus,
	MONISL_TIMER_DEFINITIONS,
	readMonislTimerStatusTx,
	startMonislCampaignTimer,
	startMonislCampaignTimerTx,
	startMonislMbeginTimer,
	startMonislMbeginTimerTx
} from '../../src/Scenario/Service/monislTimer.service.js';

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { $transaction: vi.fn() } }));

vi.mock('../../src/prisma.js', () => ({ prisma: prismaMock }));

type ScenarioRow = { progression: number; state: Prisma.JsonValue | null } | null;
type UpsertArgs = { create: Record<string, unknown>; update: Record<string, unknown> };

function makeTx(initialRow: ScenarioRow = null) {
	let row = initialRow;
	const events: string[] = [];
	const findUnique = vi.fn(async () => {
		events.push('read');
		return row;
	});
	const upsert = vi.fn(async (args: UpsertArgs) => {
		events.push('write');
		row = row
			? { ...row, ...(args.update as Partial<NonNullable<ScenarioRow>>) }
			: (args.create as unknown as NonNullable<ScenarioRow>);
		return row;
	});
	const executeRaw = vi.fn(async (_query: TemplateStringsArray, lockKey: string) => {
		events.push('lock');
		return lockKey;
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

function makeV1State() {
	return {
		version: MONISL_STATE_VERSION_V1,
		account: {},
		timers: {},
		mbegin: {},
		milestones: {},
		cuzco: {}
	} as unknown as Prisma.JsonValue;
}

function stateAt(
	progression: number,
	patch: Partial<typeof initialMonislScenarioState> = {}
): Extract<MonislScenarioSnapshot, { kind: 'v2' }> {
	return {
		kind: 'v2',
		exists: true,
		version: 2,
		progression,
		state: { ...initialMonislScenarioState, ...patch }
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));
	prismaMock.$transaction.mockReset();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('Monster Island persistent timers', () => {
	it('defines the five approved durations and their independent storage fields', () => {
		expect(
			Object.fromEntries(Object.entries(MONISL_TIMER_DEFINITIONS).map(([key, value]) => [key, value.durationMs]))
		).toEqual({
			mbeginFirstWait: 2 * 60 * 60 * 1_000,
			mbeginSecondWait: 60 * 60 * 1_000,
			mayinca: 4 * 60 * 60 * 1_000,
			frutox: 20 * 60 * 60 * 1_000,
			vegetox: 7 * 60 * 60 * 1_000
		});
		expect(MONISL_TIMER_DEFINITIONS.mbeginFirstWait.field).not.toBe(MONISL_TIMER_DEFINITIONS.mbeginSecondWait.field);
	});

	it('reports an unstarted timer without inventing a start or a remaining countdown', () => {
		const status = getMonislTimerStatus(
			{ kind: 'missing', exists: false, version: 2, progression: 0, state: initialMonislScenarioState },
			'mayinca',
			new Date('2026-12-01T12:00:00.000Z')
		);

		expect(status).toMatchObject({
			started: false,
			startedAt: null,
			expiresAt: null,
			remainingMs: null,
			satisfied: false
		});
	});

	it('uses the strict greater-than expiration rule before, at, and after the deadline', () => {
		const startedAt = '2026-12-01T12:00:00.000Z';
		const snapshot = stateAt(1, { timers: { mayincaStartedAt: startedAt } });
		const expiresAt = new Date(Date.parse(startedAt) + 4 * 60 * 60 * 1_000);

		expect(getMonislTimerStatus(snapshot, 'mayinca', new Date(expiresAt.getTime() - 1))).toMatchObject({
			expiresAt: expiresAt.toISOString(),
			remainingMs: 1,
			satisfied: false
		});
		expect(getMonislTimerStatus(snapshot, 'mayinca', expiresAt)).toMatchObject({ remainingMs: 0, satisfied: false });
		expect(getMonislTimerStatus(snapshot, 'mayinca', new Date(expiresAt.getTime() + 1))).toMatchObject({
			remainingMs: 0,
			satisfied: true
		});
	});

	it('never reports negative remaining time and rejects an invalid supplied clock', () => {
		const snapshot = stateAt(6, { timers: { frutoxStartedAt: '2026-11-30T00:00:00.000Z' } });
		expect(getMonislTimerStatus(snapshot, 'frutox', new Date('2026-12-10T00:00:00.000Z')).remainingMs).toBe(0);
		expect(() => getMonislTimerStatus(snapshot, 'frutox', new Date(Number.NaN))).toThrow(RangeError);
	});

	it('keeps timer calculations independent', () => {
		const snapshot = stateAt(11, {
			timers: { mayincaStartedAt: '2026-12-01T12:00:00.000Z', vegetoxStartedAt: '2026-12-01T12:00:00.000Z' }
		});
		const now = new Date('2026-12-01T13:00:00.000Z');

		expect(getMonislTimerStatus(snapshot, 'mayinca', now).remainingMs).toBe(3 * 60 * 60 * 1_000);
		expect(getMonislTimerStatus(snapshot, 'vegetox', now).remainingMs).toBe(6 * 60 * 60 * 1_000);
		expect(getMonislTimerStatus(snapshot, 'frutox', now).started).toBe(false);
	});

	it('reads persisted timer status without writes or lock acquisition', async () => {
		const db = makeTx({
			progression: 5,
			state: {
				...initialMonislScenarioState,
				timers: { frutoxStartedAt: '2026-12-01T12:00:00.000Z' }
			} as Prisma.JsonValue
		});
		const snapshot = await readMonislScenarioState(db.tx, 'user-1');

		expect(getMonislTimerStatus(snapshot, 'frutox', new Date('2026-12-01T13:00:00.000Z')).remainingMs).toBe(
			19 * 60 * 60 * 1_000
		);
		expect(db.upsert).not.toHaveBeenCalled();
		expect(db.executeRaw).not.toHaveBeenCalled();
	});

	it('starts an mbegin clock once and preserves the other timer namespace data', async () => {
		const existingState = { ...initialMonislScenarioState, account: { mgard1: true } };
		const db = makeTx({ progression: 0, state: existingState as Prisma.JsonValue });
		const first = await startMonislMbeginTimerTx(db.tx, 'user-1', 'mbeginFirstWait');
		const firstStartedAt = first.startedAt;

		vi.setSystemTime(new Date('2026-12-01T13:00:00.000Z'));
		const repeated = await startMonislMbeginTimerTx(db.tx, 'user-1', 'mbeginFirstWait');

		expect(first).toEqual({ kind: 'started', startedAt: '2026-12-01T12:00:00.000Z' });
		expect(repeated).toEqual({ kind: 'already-started', startedAt: firstStartedAt });
		expect(db.row?.progression).toBe(0);
		expect(db.row?.state).toMatchObject({
			account: { mgard1: true },
			mbegin: { waitTwoHoursStartedAt: firstStartedAt }
		});
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('starts the approved Mayinca timer atomically with transition 1 to 2', async () => {
		const db = makeTx({ progression: 1, state: initialMonislScenarioState as unknown as Prisma.JsonValue });
		const result = await startMonislCampaignTimerTx(db.tx, 'user-1', 'mayinca', {
			operationId: 'mayinca-wait-start',
			expectedStage: 1,
			targetStage: 2
		});

		expect(result).toEqual({ kind: 'applied', from: 1, to: 2, operationId: 'mayinca-wait-start' });
		expect(db.row?.progression).toBe(2);
		expect(db.row?.state).toMatchObject({ timers: { mayincaStartedAt: '2026-12-01T12:00:00.000Z' } });
		expect((db.row?.state as { operations: unknown[] }).operations).toHaveLength(1);
		expect(db.upsert).toHaveBeenCalledOnce();
		expect(db.events[0]).toBe('lock');
	});

	it.each([
		['mayinca', 1, 2, 'mayincaStartedAt'],
		['frutox', 5, 6, 'frutoxStartedAt'],
		['vegetox', 10, 11, 'vegetoxStartedAt']
	] as const)('binds %s to its approved transition and timestamp field', async (timerId, from, to, field) => {
		const db = makeTx({ progression: from, state: initialMonislScenarioState as unknown as Prisma.JsonValue });
		const result = await startMonislCampaignTimerTx(db.tx, 'user-1', timerId, {
			operationId: `${timerId}-start`,
			expectedStage: from,
			targetStage: to
		});

		expect(result).toMatchObject({ kind: 'applied', from, to });
		expect((db.row?.state as { timers: Record<string, string> }).timers[field]).toBe('2026-12-01T12:00:00.000Z');
		expect(db.upsert).toHaveBeenCalledOnce();
	});

	it('replays the timestamp in the receipt on exact retry and after later advancement', async () => {
		const db = makeTx({ progression: 1, state: initialMonislScenarioState as unknown as Prisma.JsonValue });
		const request = { operationId: 'mayinca-idempotent', expectedStage: 1, targetStage: 2 };
		await startMonislCampaignTimerTx(db.tx, 'user-1', 'mayinca', request);
		const recordedStart = (db.row?.state as { timers: { mayincaStartedAt: string } }).timers.mayincaStartedAt;

		vi.setSystemTime(new Date('2026-12-03T15:00:00.000Z'));
		await expect(startMonislCampaignTimerTx(db.tx, 'user-1', 'mayinca', request)).resolves.toEqual({
			kind: 'already-applied',
			progression: 2,
			operationId: request.operationId
		});
		await transitionMonislScenarioTx(db.tx, 'user-1', {
			operationId: 'later-stage',
			expectedStage: 2,
			targetStage: 3
		});
		await expect(startMonislCampaignTimerTx(db.tx, 'user-1', 'mayinca', request)).resolves.toMatchObject({
			kind: 'already-applied',
			progression: 3
		});

		expect((db.row?.state as { timers: { mayincaStartedAt: string } }).timers.mayincaStartedAt).toBe(recordedStart);
		expect(db.upsert).toHaveBeenCalledTimes(2);
	});

	it('rejects a timer transition with a stage pair outside its approved binding', async () => {
		const db = makeTx({ progression: 1, state: initialMonislScenarioState as unknown as Prisma.JsonValue });

		await expect(
			startMonislCampaignTimerTx(db.tx, 'user-1', 'mayinca', {
				operationId: 'wrong-stage',
				expectedStage: 1,
				targetStage: 3
			})
		).rejects.toMatchObject({ code: 'invalid-transition' });
		expect(db.upsert).not.toHaveBeenCalled();
	});

	it('returns conflict without resetting a pre-existing timer or advancing an incompatible stage', async () => {
		const alreadyStarted = makeTx({
			progression: 1,
			state: {
				...initialMonislScenarioState,
				timers: { mayincaStartedAt: '2026-12-01T11:00:00.000Z' }
			} as Prisma.JsonValue
		});
		await expect(
			startMonislCampaignTimerTx(alreadyStarted.tx, 'user-1', 'mayinca', {
				operationId: 'different-id',
				expectedStage: 1,
				targetStage: 2
			})
		).resolves.toMatchObject({ kind: 'conflict' });
		expect(alreadyStarted.upsert).not.toHaveBeenCalled();

		const wrongCurrentStage = makeTx({
			progression: 0,
			state: initialMonislScenarioState as unknown as Prisma.JsonValue
		});
		await expect(
			startMonislCampaignTimerTx(wrongCurrentStage.tx, 'user-1', 'mayinca', {
				operationId: 'stale-stage',
				expectedStage: 1,
				targetStage: 2
			})
		).resolves.toMatchObject({ kind: 'conflict' });
		expect(wrongCurrentStage.upsert).not.toHaveBeenCalled();
	});

	it('rejects v1 writes without conversion and rejects invalid stored timer dates on reads', async () => {
		const legacy = makeTx({ progression: 0, state: makeV1State() });
		await expect(startMonislMbeginTimerTx(legacy.tx, 'user-1', 'mbeginFirstWait')).rejects.toMatchObject({
			code: 'legacy-state-readonly'
		});
		expect(legacy.upsert).not.toHaveBeenCalled();

		const invalid = makeTx({
			progression: 1,
			state: { ...initialMonislScenarioState, timers: { mayincaStartedAt: 'not-a-date' } } as Prisma.JsonValue
		});
		await expect(readMonislTimerStatusTx(invalid.tx, 'user-1', 'mayinca')).rejects.toMatchObject({
			code: 'invalid-state'
		});
		expect(invalid.upsert).not.toHaveBeenCalled();
	});

	it('does not advance progression automatically after a timer becomes ready', () => {
		const snapshot = stateAt(2, { timers: { mayincaStartedAt: '2026-12-01T00:00:00.000Z' } });
		const status = getMonislTimerStatus(snapshot, 'mayinca', new Date('2026-12-02T00:00:00.001Z'));

		expect(status.satisfied).toBe(true);
		expect(snapshot.progression).toBe(2);
	});

	it('keeps campaign timer start behind the account lock in its public wrapper', async () => {
		const db = makeTx({ progression: 1, state: initialMonislScenarioState as unknown as Prisma.JsonValue });
		prismaMock.$transaction.mockImplementation(async callback => callback(db.tx));

		await startMonislCampaignTimer('user-1', 'mayinca', {
			operationId: 'public-mayinca',
			expectedStage: 1,
			targetStage: 2
		});

		expect(db.events).toEqual(['lock', 'read', 'read', 'write']);
		expect(db.executeRaw).toHaveBeenCalledOnce();
		expect(db.upsert).toHaveBeenCalledOnce();

		const mbeginDb = makeTx({ progression: 0, state: initialMonislScenarioState as unknown as Prisma.JsonValue });
		prismaMock.$transaction.mockImplementation(async callback => callback(mbeginDb.tx));
		await startMonislMbeginTimer('user-1', 'mbeginSecondWait');
		expect(mbeginDb.events[0]).toBe('lock');
		expect(mbeginDb.executeRaw).toHaveBeenCalledOnce();
	});
});
