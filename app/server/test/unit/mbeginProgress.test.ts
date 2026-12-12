import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import {
	applyMbeginActionTx,
	getMbeginViewTx,
	MBEGIN_IMPLEMENTED_ACTION_IDS,
	readMbeginTx
} from '../../src/Scenario/Service/mbeginProgress.service.js';
import { initialMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';

const features = vi.hoisted(() => ({ monisl: true }));
vi.mock('../../src/config/game.config.js', () => ({
	default: {
		world: {
			get activeFeatures() {
				return features.monisl ? ['monisl'] : [];
			}
		}
	}
}));

type ScenarioRow = { progression: number; tracking: number; state: unknown };

const NOW = new Date('2026-12-01T12:00:00.000Z');
const STARTED_AT = '2026-12-01T06:00:00.000Z';
const FIRST_WAIT_AT = '2026-12-01T06:00:00.000Z';
const SECOND_WAIT_AT = '2026-12-01T08:00:00.001Z';

function scenarioState(overrides: Record<string, unknown> = {}) {
	return {
		...structuredClone(initialMonislScenarioState),
		account: { hotpanConsumedAt: STARTED_AT, mgard1: true, mgard2: true },
		...overrides
	};
}

function mbeginMetadata(progression: number): Record<string, string | number> {
	if (progression === 0) return {};
	const fields: Record<string, string | number> = { startedAt: STARTED_AT };
	if (progression >= 5) fields.waitTwoHoursStartedAt = FIRST_WAIT_AT;
	if (progression >= 7) fields.waitOneHourStartedAt = SECOND_WAIT_AT;
	if (progression === 13) {
		fields.completedAt = '2026-12-01T09:00:00.002Z';
		fields.xpRecipientDinozId = 44;
		fields.xpAwardedAt = '2026-12-01T09:00:00.002Z';
	}
	return fields;
}

function dinozRecord(overrides: Record<string, unknown> = {}) {
	return {
		id: 41,
		userId: 'user-1',
		placeId: PlaceEnum.PORT_MONSTRUEUX,
		life: 100,
		state: null,
		concentration: null,
		experience: 0,
		status: [{ statusId: DinozStatusId.MONISL }],
		...overrides
	};
}

function makeHarness(
	options: {
		mbeginProgression?: number | null;
		mbeginTracking?: number;
		state?: unknown;
		dinoz?: ReturnType<typeof dinozRecord> | null;
		updateCount?: number;
		throwOnUpsert?: boolean;
		throwOnUpdate?: boolean;
		throwOnXpUpdate?: boolean;
	} = {}
) {
	const rows = new Map<string, ScenarioRow>();
	if (options.mbeginProgression !== null && options.mbeginProgression !== undefined) {
		rows.set('mbegin', {
			progression: options.mbeginProgression,
			tracking: options.mbeginTracking ?? 0,
			state: null
		});
	}
	if (options.state !== undefined) rows.set('monisl', { progression: 0, tracking: 0, state: options.state });
	else rows.set('monisl', { progression: 0, tracking: 0, state: scenarioState() });

	const events: string[] = [];
	const findUnique = vi.fn(async ({ where }: { where: { scenarioKey_userId: { scenarioKey: string } } }) => {
		events.push(`read:${where.scenarioKey_userId.scenarioKey}`);
		return rows.get(where.scenarioKey_userId.scenarioKey) ?? null;
	});
	const updateMany = vi.fn(
		async ({ where, data }: { where: { scenarioKey: string; progression: number }; data: { progression: number } }) => {
			events.push('update-mbegin');
			if (options.throwOnUpdate) throw new Error('injected progression write failure');
			const row = rows.get(where.scenarioKey);
			if (!row || row.progression !== where.progression) return { count: 0 };
			if (options.updateCount === 0) return { count: 0 };
			rows.set(where.scenarioKey, { ...row, progression: data.progression });
			return { count: 1 };
		}
	);
	const createMany = vi.fn(
		async ({ data }: { data: Array<{ scenarioKey: string; progression: number; tracking: number }> }) => {
			events.push('create-mbegin');
			if (options.throwOnUpdate) throw new Error('injected progression write failure');
			const [entry] = data;
			if (!entry || rows.has(entry.scenarioKey)) return { count: 0 };
			rows.set(entry.scenarioKey, { progression: entry.progression, tracking: entry.tracking, state: null });
			return { count: 1 };
		}
	);
	const upsert = vi.fn(
		async ({
			where,
			create,
			update
		}: {
			where: { scenarioKey_userId: { scenarioKey: string } };
			create: Record<string, unknown>;
			update: Record<string, unknown>;
		}) => {
			const key = where.scenarioKey_userId.scenarioKey;
			events.push(`upsert:${key}`);
			if (options.throwOnUpsert) throw new Error('injected state write failure');
			const previous = rows.get(key);
			const next = {
				...(previous ?? { progression: 0, tracking: 0, state: null }),
				...create,
				...(previous ? update : {})
			} as ScenarioRow;
			rows.set(key, next);
			return next;
		}
	);
	const stateUpdate = vi.fn(async ({ data }: { data: { state: unknown; updatedAt: Date } }) => {
		events.push('update:monisl');
		if (options.throwOnUpsert) throw new Error('injected state write failure');
		const previous = rows.get('monisl')!;
		rows.set('monisl', { ...previous, state: data.state });
	});
	const lock = vi.fn(async () => {
		events.push('account-lock');
		return 1;
	});
	const actorDinoz = options.dinoz === undefined ? dinozRecord() : options.dinoz;
	const dinozFindUnique = vi.fn(async () => actorDinoz);
	const dinozUpdate = vi.fn(
		async ({ where, data }: { where: { id: number }; data: { experience: { increment: number } } }) => {
			events.push('update-dinoz-xp');
			if (options.throwOnXpUpdate) throw new Error('injected XP write failure');
			if (!actorDinoz || actorDinoz.id !== where.id) throw new Error('Dinoz not found during XP update');
			actorDinoz.experience += data.experience.increment;
			return actorDinoz;
		}
	);
	const tx = {
		$executeRaw: lock,
		userScenario: {
			findUnique,
			findUniqueOrThrow: async () => ({ updatedAt: NOW }),
			updateMany,
			createMany,
			upsert,
			update: stateUpdate
		},
		dinoz: { findUnique: dinozFindUnique, update: dinozUpdate }
	} as unknown as Prisma.TransactionClient;

	return {
		tx,
		rows,
		events,
		findUnique,
		updateMany,
		createMany,
		upsert,
		stateUpdate,
		lock,
		dinozFindUnique,
		dinozUpdate,
		actorDinoz
	};
}

describe('mbegin account progression service', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		features.monisl = true;
	});

	describe('read-only snapshots and views', () => {
		it('reads an account with no mbegin row as stage zero without creating rows or timers', async () => {
			const db = makeHarness({ mbeginProgression: null });
			const result = await readMbeginTx(db.tx, 'user-1', NOW);
			expect(result).toMatchObject({
				progression: 0,
				exists: false,
				state: { account: { mgard1: true, mgard2: true } }
			});
			expect(db.rows.has('mbegin')).toBe(false);
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.createMany).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it('reads coherent active and completed stages without writes', async () => {
			const active = makeHarness({
				mbeginProgression: 8,
				state: scenarioState({ mbegin: mbeginMetadata(8) })
			});
			await expect(readMbeginTx(active.tx, 'user-1', NOW)).resolves.toMatchObject({ progression: 8, exists: true });
			const completed = makeHarness({
				mbeginProgression: 13,
				state: scenarioState({ mbegin: mbeginMetadata(13) })
			});
			await expect(readMbeginTx(completed.tx, 'user-1', NOW)).resolves.toMatchObject({ progression: 13 });
			expect(active.updateMany).not.toHaveBeenCalled();
			expect(active.createMany).not.toHaveBeenCalled();
			expect(active.upsert).not.toHaveBeenCalled();
		});

		it('returns timer calculations without starting or advancing either wait', async () => {
			const db = makeHarness({ mbeginProgression: 5, state: scenarioState({ mbegin: mbeginMetadata(5) }) });
			const view = await getMbeginViewTx(db.tx, 'user-1', NOW);
			expect(view.firstWait).toMatchObject({ started: true, satisfied: true });
			expect(view.secondWait).toMatchObject({ started: false, satisfied: false });
			expect(view.progression).toBe(5);
			expect(db.upsert).not.toHaveBeenCalled();
			expect(db.updateMany).not.toHaveBeenCalled();
		});

		it('rejects v1, invalid progress, and incoherent metadata without repairing them', async () => {
			const legacyState = {
				version: 1,
				account: {},
				timers: {},
				mbegin: {},
				milestones: {},
				cuzco: {}
			};
			const legacy = makeHarness({ mbeginProgression: 1, state: legacyState });
			await expect(readMbeginTx(legacy.tx, 'user-1', NOW)).rejects.toMatchObject({ code: 'legacy-state-readonly' });
			const invalidProgress = makeHarness({ mbeginProgression: 14 });
			await expect(readMbeginTx(invalidProgress.tx, 'user-1', NOW)).rejects.toMatchObject({
				code: 'mbegin.invalidState'
			});
			const contradictory = makeHarness({ mbeginProgression: 5, state: scenarioState() });
			await expect(readMbeginTx(contradictory.tx, 'user-1', NOW)).rejects.toMatchObject({
				code: 'mbegin.invalidState'
			});
			expect(contradictory.upsert).not.toHaveBeenCalled();
		});
	});

	describe('start', () => {
		it('creates progression and startedAt atomically in the supplied transaction', async () => {
			const db = makeHarness({ mbeginProgression: null });
			const result = await applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW);
			expect(result).toEqual({ kind: 'applied', actionId: 'start', from: 0, to: 1 });
			expect(db.rows.get('mbegin')).toMatchObject({ progression: 1, tracking: 0 });
			expect((db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>).mbegin.startedAt).toBe(
				NOW.toISOString()
			);
			expect(db.events.indexOf('account-lock')).toBeLessThan(db.events.indexOf('read:mbegin'));
			expect(db.stateUpdate).toHaveBeenCalledWith(
				expect.objectContaining({ data: expect.objectContaining({ updatedAt: NOW }) })
			);
		});

		it.each([
			[{ mgard1: false, mgard2: true }, 'mgard1'],
			[{ mgard1: true, mgard2: false }, 'mgard2'],
			[{}, 'both']
		])('requires both persistent guard indicators (%s)', async (flags, missing) => {
			const db = makeHarness({
				mbeginProgression: null,
				state: scenarioState({ account: { ...flags, hotpanConsumedAt: STARTED_AT } })
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toMatchObject({
				code: 'mbegin.guardPrerequisitesRequired'
			});
			expect(db.rows.has('mbegin')).toBe(false);
			expect(db.upsert).not.toHaveBeenCalled();
			expect(db.dinozFindUnique).toHaveBeenCalledOnce();
			void missing;
		});

		it('rejects start when the global switch is disabled or the account has not delivered its own bread', async () => {
			const db = makeHarness({ state: scenarioState({ account: { mgard1: true, mgard2: true } }) });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toMatchObject({
				code: 'monisl.deliveryRequired'
			});
			features.monisl = false;
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toMatchObject({
				code: 'dialogNotAvailable'
			});
			expect(db.createMany).not.toHaveBeenCalled();
		});

		it('checks guard prerequisites before returning a superseded start result', async () => {
			const db = makeHarness({
				mbeginProgression: 1,
				state: scenarioState({ account: { hotpanConsumedAt: STARTED_AT }, mbegin: { startedAt: STARTED_AT } })
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toMatchObject({
				code: 'mbegin.guardPrerequisitesRequired'
			});
			expect(db.stateUpdate).not.toHaveBeenCalled();
		});

		it('does not restart startedAt or write again when start is structurally superseded', async () => {
			const db = makeHarness({ mbeginProgression: 1, state: scenarioState({ mbegin: { startedAt: STARTED_AT } }) });
			await expect(
				applyMbeginActionTx(db.tx, 'user-1', 41, 'start', new Date('2026-12-02T00:00:00Z'))
			).resolves.toEqual({
				kind: 'structurally-superseded',
				actionId: 'start',
				progression: 1,
				alreadyApplied: false
			});
			expect(db.rows.get('monisl')?.state).toMatchObject({ mbegin: { startedAt: STARTED_AT } });
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});
	});

	describe('ordinary authorized transitions', () => {
		it.each([
			{ actionId: 'instructions', from: 1, to: 2, placeId: PlaceEnum.PORT_MONSTRUEUX },
			{ actionId: 'takeBriefcase', from: 2, to: 3, placeId: PlaceEnum.PORT_MONSTRUEUX },
			{ actionId: 'returnInstructions', from: 8, to: 9, placeId: PlaceEnum.PLACE_DU_MARCHE },
			{ actionId: 'takeReturnBriefcase', from: 9, to: 10, placeId: PlaceEnum.PLACE_DU_MARCHE }
		])(
			'applies $actionId conditionally using the server action definition',
			async ({ actionId, from, to, placeId }) => {
				const db = makeHarness({
					mbeginProgression: from,
					state: scenarioState({ mbegin: mbeginMetadata(from) }),
					dinoz: dinozRecord({ placeId })
				});
				await expect(applyMbeginActionTx(db.tx, 'user-1', 41, actionId, NOW)).resolves.toEqual({
					kind: 'applied',
					actionId,
					from,
					to
				});
				expect(db.updateMany).toHaveBeenCalledWith({
					where: { userId: 'user-1', scenarioKey: 'mbegin', progression: from },
					data: { progression: to }
				});
				expect(db.rows.get('mbegin')?.progression).toBe(to);
			}
		);

		it('preserves account, timer, milestone and unrelated metadata during a transition', async () => {
			const originalState = scenarioState({
				account: { mgard1: true, mgard2: true, msergt: true },
				timers: { mayincaStartedAt: STARTED_AT },
				milestones: { mainStoryCompletedAt: '2026-11-01T00:00:00.000Z' },
				mbegin: { startedAt: STARTED_AT }
			});
			const db = makeHarness({ mbeginProgression: 1, state: originalState });
			await applyMbeginActionTx(db.tx, 'user-1', 41, 'instructions', NOW);
			expect(db.rows.get('monisl')?.state).toEqual(originalState);
			expect(db.rows.get('mbegin')?.progression).toBe(2);
		});

		it('returns structural supersession without claiming a recorded receipt or writing', async () => {
			const db = makeHarness({ mbeginProgression: 3, state: scenarioState({ mbegin: mbeginMetadata(3) }) });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'instructions', NOW)).resolves.toMatchObject({
				kind: 'structurally-superseded',
				alreadyApplied: false
			});
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.createMany).not.toHaveBeenCalled();
		});

		it('rejects a Dinoz not owned by the account before revealing a conflict or supersession', async () => {
			const db = makeHarness({
				mbeginProgression: 3,
				state: scenarioState({ mbegin: mbeginMetadata(3) }),
				dinoz: dinozRecord({ userId: 'other' })
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'instructions', NOW)).rejects.toMatchObject({
				code: 'dinozDoesNotBelongToUser'
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'handBack', NOW)).rejects.toMatchObject({
				code: 'dinozDoesNotBelongToUser'
			});
			expect(db.findUnique).not.toHaveBeenCalled();
		});

		it('returns conflict for an action ahead of the current stage', async () => {
			const db = makeHarness({ mbeginProgression: 0 });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'instructions', NOW)).resolves.toMatchObject({
				kind: 'conflict',
				reason: 'out-of-order'
			});
			expect(db.dinozFindUnique).toHaveBeenCalledOnce();
			expect(db.updateMany).not.toHaveBeenCalled();
		});

		it('returns conflict when the conditional progression write loses a race', async () => {
			const db = makeHarness({
				mbeginProgression: 1,
				state: scenarioState({ mbegin: mbeginMetadata(1) }),
				updateCount: 0
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'instructions', NOW)).resolves.toMatchObject({
				kind: 'conflict',
				reason: 'conditional-write'
			});
			expect(db.upsert).not.toHaveBeenCalled();
		});
	});

	describe('Dinoz ownership, interaction state and access', () => {
		it('rejects a missing Dinoz', async () => {
			const db = makeHarness({ mbeginProgression: 0, dinoz: null });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 404, 'start', NOW)).rejects.toMatchObject({
				code: 'dinozNotFound'
			});
		});

		it('rejects a Dinoz owned by another account', async () => {
			const db = makeHarness({ mbeginProgression: 0, dinoz: dinozRecord({ userId: 'other-user' }) });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toMatchObject({
				code: 'dinozDoesNotBelongToUser'
			});
		});

		it.each([
			{ label: 'dead', changes: { life: 0 } },
			{ label: 'busy', changes: { state: 'CLINIC' } },
			{ label: 'concentrating', changes: { concentration: { dinozId: 41 } } },
			{ label: 'without individual island access', changes: { status: [] } }
		])('rejects a $label Dinoz without writes', async ({ changes }) => {
			const db = makeHarness({ mbeginProgression: null, dinoz: dinozRecord(changes) });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toBeTruthy();
			expect(db.rows.has('mbegin')).toBe(false);
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.createMany).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it('rejects the wrong location', async () => {
			const db = makeHarness({ mbeginProgression: 0, dinoz: dinozRecord({ placeId: PlaceEnum.PORT_DE_PRECHE }) });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toMatchObject({
				code: 'mbegin.wrongLocation'
			});
		});

		it('continues the account mission with a different eligible Dinoz', async () => {
			const db = makeHarness({
				mbeginProgression: 1,
				state: scenarioState({ mbegin: mbeginMetadata(1) }),
				dinoz: dinozRecord({ id: 52 })
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'instructions', NOW)).resolves.toMatchObject({
				kind: 'applied'
			});
			expect(db.dinozFindUnique).toHaveBeenCalledOnce();
			expect(db.rows.get('mbegin')?.progression).toBe(2);
		});
	});

	describe('E3 persistent waits', () => {
		it('advances askCousin through 3 → 4 → 5 and starts the first account timer with the supplied now', async () => {
			const db = makeHarness({
				mbeginProgression: 3,
				state: scenarioState({ mbegin: mbeginMetadata(3) }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
			});

			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'askCousin', NOW)).resolves.toEqual({
				kind: 'applied',
				actionId: 'askCousin',
				from: 3,
				to: 5
			});
			expect(db.rows.get('mbegin')?.progression).toBe(5);
			expect((db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>).mbegin.waitTwoHoursStartedAt).toBe(
				NOW.toISOString()
			);
			expect(db.updateMany).toHaveBeenCalledWith({
				where: { userId: 'user-1', scenarioKey: 'mbegin', progression: 3 },
				data: { progression: 5 }
			});
			expect(db.events.indexOf('update-mbegin')).toBeLessThan(db.events.indexOf('upsert:monisl'));
			expect(db.lock).toHaveBeenCalledOnce();
		});

		it('does not restart the first wait when askCousin is repeated after the transition', async () => {
			const originalWait = '2026-12-01T07:00:00.000Z';
			const db = makeHarness({
				mbeginProgression: 5,
				state: scenarioState({ mbegin: { startedAt: STARTED_AT, waitTwoHoursStartedAt: originalWait } }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
			});

			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'askCousin', NOW)).resolves.toMatchObject({
				kind: 'structurally-superseded',
				alreadyApplied: false
			});
			expect((db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>).mbegin.waitTwoHoursStartedAt).toBe(
				originalWait
			);
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it.each([
			{ offsetMs: -1, expected: 'wait-pending', remainingMs: 1 },
			{ offsetMs: 0, expected: 'wait-pending', remainingMs: 0 },
			{ offsetMs: 1, expected: 'applied', remainingMs: null }
		] as const)(
			'enforces the strict first-wait boundary at offset $offsetMs ms',
			async ({ offsetMs, expected, remainingMs }) => {
				const waitStartedAt = '2026-12-01T06:00:00.000Z';
				const waitEndsAt = Date.parse(waitStartedAt) + 2 * 60 * 60 * 1_000;
				const now = new Date(waitEndsAt + offsetMs);
				const db = makeHarness({
					mbeginProgression: 5,
					state: scenarioState({ mbegin: { startedAt: STARTED_AT, waitTwoHoursStartedAt: waitStartedAt } }),
					dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
				});

				const result = await applyMbeginActionTx(db.tx, 'user-1', 41, 'finishFirstWait', now);
				if (expected === 'wait-pending') {
					expect(result).toMatchObject({
						kind: 'wait-pending',
						actionId: 'finishFirstWait',
						timer: { remainingMs, satisfied: false }
					});
					expect(db.updateMany).not.toHaveBeenCalled();
					expect(db.upsert).not.toHaveBeenCalled();
				} else {
					expect(result).toEqual({ kind: 'applied', actionId: 'finishFirstWait', from: 5, to: 6 });
					expect(db.rows.get('mbegin')?.progression).toBe(6);
				}
			}
		);

		it('cannot start the second wait before the first wait is complete', async () => {
			const db = makeHarness({
				mbeginProgression: 5,
				state: scenarioState({ mbegin: { startedAt: STARTED_AT, waitTwoHoursStartedAt: FIRST_WAIT_AT } }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
			});

			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'askAgain', NOW)).resolves.toMatchObject({
				kind: 'conflict',
				reason: 'out-of-order'
			});
			expect(db.upsert).not.toHaveBeenCalled();
			const exactExpiry = makeHarness({
				mbeginProgression: 6,
				state: scenarioState({ mbegin: { startedAt: STARTED_AT, waitTwoHoursStartedAt: FIRST_WAIT_AT } }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
			});
			await expect(
				applyMbeginActionTx(
					exactExpiry.tx,
					'user-1',
					41,
					'askAgain',
					new Date(Date.parse(FIRST_WAIT_AT) + 2 * 60 * 60 * 1_000)
				)
			).rejects.toMatchObject({ code: 'mbegin.invalidState' });
			expect(exactExpiry.upsert).not.toHaveBeenCalled();
		});

		it('starts the second wait only after stage 6 and preserves the first timer', async () => {
			const db = makeHarness({
				mbeginProgression: 6,
				state: scenarioState({ mbegin: mbeginMetadata(6) }),
				dinoz: dinozRecord({ id: 52, placeId: PlaceEnum.PLACE_DU_MARCHE })
			});

			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'askAgain', NOW)).resolves.toEqual({
				kind: 'applied',
				actionId: 'askAgain',
				from: 6,
				to: 7
			});
			const state = db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>;
			expect(state.mbegin.waitTwoHoursStartedAt).toBe(FIRST_WAIT_AT);
			expect(state.mbegin.waitOneHourStartedAt).toBe(NOW.toISOString());
			expect(db.rows.get('mbegin')?.progression).toBe(7);
			expect(db.lock).toHaveBeenCalledOnce();
		});

		it('does not restart the second wait when askAgain is repeated', async () => {
			const db = makeHarness({
				mbeginProgression: 7,
				state: scenarioState({ mbegin: mbeginMetadata(7) }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
			});
			const previousWait = (db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>).mbegin
				.waitOneHourStartedAt;

			await expect(
				applyMbeginActionTx(db.tx, 'user-1', 41, 'askAgain', new Date('2026-12-02T00:00:00Z'))
			).resolves.toMatchObject({
				kind: 'structurally-superseded',
				alreadyApplied: false
			});
			expect((db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>).mbegin.waitOneHourStartedAt).toBe(
				previousWait
			);
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it.each([
			{ offsetMs: -1, expected: 'wait-pending', remainingMs: 1 },
			{ offsetMs: 0, expected: 'wait-pending', remainingMs: 0 },
			{ offsetMs: 1, expected: 'applied', remainingMs: null }
		] as const)(
			'enforces the strict second-wait boundary at offset $offsetMs ms',
			async ({ offsetMs, expected, remainingMs }) => {
				const waitStartedAt = SECOND_WAIT_AT;
				const waitEndsAt = Date.parse(waitStartedAt) + 60 * 60 * 1_000;
				const now = new Date(waitEndsAt + offsetMs);
				const db = makeHarness({
					mbeginProgression: 7,
					state: scenarioState({ mbegin: mbeginMetadata(7) }),
					dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE })
				});

				const result = await applyMbeginActionTx(db.tx, 'user-1', 41, 'finishSecondWait', now);
				if (expected === 'wait-pending') {
					expect(result).toMatchObject({
						kind: 'wait-pending',
						actionId: 'finishSecondWait',
						timer: { remainingMs, satisfied: false }
					});
					expect(db.updateMany).not.toHaveBeenCalled();
					expect(db.upsert).not.toHaveBeenCalled();
				} else {
					expect(result).toEqual({ kind: 'applied', actionId: 'finishSecondWait', from: 7, to: 8 });
					expect(db.rows.get('mbegin')?.progression).toBe(8);
				}
			}
		);

		it('does not auto-advance either wait when reading the mission view', async () => {
			const db = makeHarness({ mbeginProgression: 5, state: scenarioState({ mbegin: mbeginMetadata(5) }) });
			const view = await getMbeginViewTx(db.tx, 'user-1', NOW);
			expect(view.progression).toBe(5);
			expect(view.firstWait.satisfied).toBe(true);
			expect(db.updateMany).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it('rejects a failed timer metadata write so the outer transaction can roll back the stage update', async () => {
			const db = makeHarness({
				mbeginProgression: 3,
				state: scenarioState({ mbegin: mbeginMetadata(3) }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE }),
				throwOnUpsert: true
			});

			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'askCousin', NOW)).rejects.toThrow(
				'injected state write failure'
			);
			expect(db.updateMany).toHaveBeenCalledOnce();
			expect(db.upsert).toHaveBeenCalledOnce();
		});

		it('does not start a timer when the conditional stage write loses a race', async () => {
			const db = makeHarness({
				mbeginProgression: 3,
				state: scenarioState({ mbegin: mbeginMetadata(3) }),
				dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE }),
				updateCount: 0
			});

			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'askCousin', NOW)).resolves.toMatchObject({
				kind: 'conflict',
				reason: 'conditional-write'
			});
			expect(db.upsert).not.toHaveBeenCalled();
		});
	});

	describe('E4 completion and one-time XP reward', () => {
		function completionHarness(overrides: Parameters<typeof makeHarness>[0] = {}) {
			return makeHarness({
				mbeginProgression: 10,
				state: scenarioState({ mbegin: mbeginMetadata(10), timers: { mayincaStartedAt: '2026-11-30T00:00:00.000Z' } }),
				dinoz: dinozRecord({ id: 52, placeId: PlaceEnum.PORT_MONSTRUEUX }),
				...overrides
			});
		}

		it('completes 10 → 11 → 12 → 13 and grants exactly 5 XP to the completing Dinoz', async () => {
			const db = completionHarness();
			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'handBack', NOW)).resolves.toEqual({
				kind: 'applied',
				actionId: 'handBack',
				from: 10,
				to: 13
			});
			expect(db.rows.get('mbegin')?.progression).toBe(13);
			expect(db.actorDinoz?.experience).toBe(5);
			expect(db.dinozUpdate).toHaveBeenCalledWith({
				where: { id: 52 },
				data: { experience: { increment: 5 } }
			});
			const state = db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>;
			expect(state.mbegin).toMatchObject({
				completedAt: NOW.toISOString(),
				xpRecipientDinozId: 52,
				xpAwardedAt: NOW.toISOString()
			});
			expect(state.timers.mayincaStartedAt).toBe('2026-11-30T00:00:00.000Z');
			expect(db.events.indexOf('update-mbegin')).toBeLessThan(db.events.indexOf('update-dinoz-xp'));
			expect(db.events.indexOf('update-dinoz-xp')).toBeLessThan(db.events.indexOf('upsert:monisl'));
			expect(db.lock).toHaveBeenCalledOnce();
		});

		it('allows a different eligible Dinoz from the one that started the account mission to receive XP', async () => {
			const db = completionHarness({ dinoz: dinozRecord({ id: 88, placeId: PlaceEnum.PORT_MONSTRUEUX }) });
			await applyMbeginActionTx(db.tx, 'user-1', 88, 'handBack', NOW);
			expect(db.actorDinoz?.experience).toBe(5);
			expect((db.rows.get('monisl')?.state as ReturnType<typeof scenarioState>).mbegin.xpRecipientDinozId).toBe(88);
		});

		it.each([41, 77])('does not reward a repeated handBack request from Dinoz %i', async repeatedDinozId => {
			const db = completionHarness();
			await applyMbeginActionTx(db.tx, 'user-1', 52, 'handBack', NOW);
			const beforeState = structuredClone(db.rows.get('monisl')?.state);
			const beforeXp = db.actorDinoz?.experience;
			await expect(
				applyMbeginActionTx(db.tx, 'user-1', repeatedDinozId, 'handBack', new Date('2026-12-02T00:00:00Z'))
			).resolves.toMatchObject({
				kind: 'structurally-superseded',
				alreadyApplied: false
			});
			expect(db.dinozUpdate).toHaveBeenCalledOnce();
			expect(db.actorDinoz?.experience).toBe(beforeXp);
			expect(db.rows.get('monisl')?.state).toEqual(beforeState);
		});

		it('rejects handBack outside the port or with an ineligible Dinoz', async () => {
			const wrongPlace = completionHarness({ dinoz: dinozRecord({ placeId: PlaceEnum.PLACE_DU_MARCHE }) });
			await expect(applyMbeginActionTx(wrongPlace.tx, 'user-1', 41, 'handBack', NOW)).rejects.toMatchObject({
				code: 'mbegin.wrongLocation'
			});
			const noAccess = completionHarness({ dinoz: dinozRecord({ status: [] }) });
			await expect(applyMbeginActionTx(noAccess.tx, 'user-1', 41, 'handBack', NOW)).rejects.toMatchObject({
				code: 'mbegin.islandAccessRequired'
			});
			expect(wrongPlace.dinozUpdate).not.toHaveBeenCalled();
			expect(noAccess.dinozUpdate).not.toHaveBeenCalled();
		});

		it('rejects an out-of-order completion without awarding XP', async () => {
			const db = completionHarness({ mbeginProgression: 9 });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'handBack', NOW)).resolves.toMatchObject({
				kind: 'conflict',
				reason: 'out-of-order'
			});
			expect(db.dinozUpdate).not.toHaveBeenCalled();
		});

		it('does not award XP when the conditional completion write loses a race', async () => {
			const db = completionHarness({ updateCount: 0 });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'handBack', NOW)).resolves.toMatchObject({
				kind: 'conflict',
				reason: 'conditional-write'
			});
			expect(db.dinozUpdate).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it('rejects contradictory completed metadata and remains readable if the recorded recipient is gone', async () => {
			const contradictory = makeHarness({
				mbeginProgression: 13,
				state: scenarioState({ mbegin: { startedAt: STARTED_AT } }),
				dinoz: null
			});
			await expect(readMbeginTx(contradictory.tx, 'user-1', NOW)).rejects.toMatchObject({
				code: 'mbegin.invalidState'
			});
			const completedWithoutRecipient = makeHarness({
				mbeginProgression: 13,
				state: scenarioState({
					mbegin: {
						...mbeginMetadata(13),
						xpRecipientDinozId: 999
					}
				}),
				dinoz: null
			});
			await expect(readMbeginTx(completedWithoutRecipient.tx, 'user-1', NOW)).resolves.toMatchObject({
				progression: 13
			});
		});

		it('propagates an XP write failure after the conditional stage write', async () => {
			const db = completionHarness({ throwOnXpUpdate: true });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'handBack', NOW)).rejects.toThrow(
				'injected XP write failure'
			);
			expect(db.updateMany).toHaveBeenCalledOnce();
			expect(db.dinozUpdate).toHaveBeenCalledOnce();
			expect(db.events.indexOf('update-mbegin')).toBeLessThan(db.events.indexOf('update-dinoz-xp'));
		});

		it('propagates a final metadata write failure after the XP increment', async () => {
			const db = completionHarness({ throwOnUpsert: true });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 52, 'handBack', NOW)).rejects.toThrow(
				'injected state write failure'
			);
			expect(db.dinozUpdate).toHaveBeenCalledOnce();
			expect(db.events.indexOf('update-dinoz-xp')).toBeLessThan(db.events.indexOf('upsert:monisl'));
		});
	});

	describe('implemented actions and failures', () => {
		it('exposes all ten declared actions after E3 and E4', () => {
			expect(MBEGIN_IMPLEMENTED_ACTION_IDS).toEqual([
				'start',
				'instructions',
				'takeBriefcase',
				'askCousin',
				'finishFirstWait',
				'askAgain',
				'finishSecondWait',
				'returnInstructions',
				'takeReturnBriefcase',
				'handBack'
			]);
		});

		it('rejects unknown actions and invalid clocks before database access', async () => {
			const db = makeHarness();
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'madeUp', NOW)).rejects.toMatchObject({
				code: 'mbegin.unknownAction'
			});
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', new Date(Number.NaN))).rejects.toMatchObject({
				code: 'mbegin.invalidClock'
			});
			expect(db.findUnique).not.toHaveBeenCalled();
			expect(db.upsert).not.toHaveBeenCalled();
		});

		it('propagates state write failures so the caller transaction can roll back all affected rows', async () => {
			const db = makeHarness({ mbeginProgression: null, throwOnUpsert: true });
			await expect(applyMbeginActionTx(db.tx, 'user-1', 41, 'start', NOW)).rejects.toThrow(
				'injected state write failure'
			);
			expect(db.createMany).toHaveBeenCalledOnce();
			expect(db.stateUpdate).toHaveBeenCalledOnce();
		});
	});
});
