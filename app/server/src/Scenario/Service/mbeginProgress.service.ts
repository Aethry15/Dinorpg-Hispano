import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import {
	evaluateMbeginAction,
	isAllowedMbeginTransition,
	isValidMbeginActionPath,
	MBEGIN_ACTIONS,
	MBEGIN_STAGE,
	type MbeginActionId
} from '@dinorpg/core/models/scenarios/data/mbeginScenario.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { applyMissionXpReward } from '../../Mission/Controller/mission.rewards.js';
import { prisma } from '../../prisma.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import {
	type MonislScenarioSnapshot,
	type MonislScenarioState,
	MonislScenarioStateError,
	parseMonislScenarioState,
	patchMonislScenarioStateTx,
	readMonislScenarioState,
	validateMbeginProgressionCoherence
} from './monislScenarioState.service.js';
import { getMonislTimerStatus, startMonislMbeginTimerTx } from './monislTimer.service.js';

const MBEGIN_SCENARIO_KEY = 'mbegin';

const IMPLEMENTED_ACTIONS = new Set<MbeginActionId>(MBEGIN_ACTIONS.map(action => action.id));

type MbeginRow = {
	progression: number;
	tracking: number;
};

export type MbeginRead = {
	progression: number;
	tracking: number;
	exists: boolean;
	state: MonislScenarioState;
	stateSnapshot: Exclude<MonislScenarioSnapshot, { kind: 'legacy-v1' }>;
};

export type MbeginView = MbeginRead & {
	guardPrerequisites: { mgard1: boolean; mgard2: boolean };
	firstWait: ReturnType<typeof getMonislTimerStatus>;
	secondWait: ReturnType<typeof getMonislTimerStatus>;
};

export type MbeginActionResult =
	| { kind: 'applied'; actionId: MbeginActionId; from: number; to: number }
	| {
			kind: 'wait-pending';
			actionId: 'finishFirstWait' | 'finishSecondWait';
			timer: ReturnType<typeof getMonislTimerStatus>;
	  }
	| { kind: 'structurally-superseded'; actionId: MbeginActionId; progression: number; alreadyApplied: false }
	| { kind: 'conflict'; actionId: MbeginActionId; progression: number; reason: 'out-of-order' | 'conditional-write' };

function requireCoherentV2(
	snapshot: MonislScenarioSnapshot,
	progression: number,
	now: Date
): asserts snapshot is Exclude<MonislScenarioSnapshot, { kind: 'legacy-v1' }> {
	if (snapshot.kind === 'legacy-v1') throw new MonislScenarioStateError('legacy-state-readonly');
	const result = validateMbeginProgressionCoherence(progression, snapshot.state, now);
	if (!result.valid) {
		throw new ExpectedError('mbegin.invalidState', {
			statusCode: 409,
			params: { reason: result.reason, progression }
		});
	}
}

function assertValidNow(now: Date): void {
	if (!Number.isFinite(now.getTime())) {
		throw new ExpectedError('mbegin.invalidClock', { statusCode: 400 });
	}
}

/**
 * Reads the account-level mbegin progression and its v2 metadata under the
 * account lock. This performs no row creation, timer start, or progression write.
 */
export async function readMbeginTx(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<MbeginRead> {
	assertValidNow(now);
	await lockUserGameplayTransaction(tx, userId);
	const row = (await tx.userScenario.findUnique({
		where: { scenarioKey_userId: { scenarioKey: MBEGIN_SCENARIO_KEY, userId } },
		select: { progression: true, tracking: true }
	})) as MbeginRow | null;
	const progression = row?.progression ?? MBEGIN_STAGE.NOT_STARTED;
	const stateSnapshot = await readMonislScenarioState(tx, userId);
	requireCoherentV2(stateSnapshot, progression, now);
	return {
		progression,
		tracking: row?.tracking ?? 0,
		exists: row !== null,
		state: stateSnapshot.state,
		stateSnapshot
	};
}

/** Read-only view for future internal callers; timer statuses are pure calculations. */
export async function getMbeginViewTx(tx: Prisma.TransactionClient, userId: string, now: Date): Promise<MbeginView> {
	const read = await readMbeginTx(tx, userId, now);
	return {
		...read,
		guardPrerequisites: {
			mgard1: read.state.account.mgard1 === true,
			mgard2: read.state.account.mgard2 === true
		},
		firstWait: getMonislTimerStatus(read.stateSnapshot, 'mbeginFirstWait', now),
		secondWait: getMonislTimerStatus(read.stateSnapshot, 'mbeginSecondWait', now)
	};
}

async function validateActionDinoz(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number,
	placeId: number
): Promise<void> {
	const dinoz = await tx.dinoz.findUnique({
		where: { id: dinozId },
		select: {
			id: true,
			userId: true,
			placeId: true,
			life: true,
			state: true,
			concentration: { select: { dinozId: true } },
			status: { select: { statusId: true } }
		}
	});
	if (!dinoz) throw new ExpectedError('dinozNotFound', { statusCode: 404, params: { dinozId } });
	if (dinoz.userId !== userId) {
		throw new ExpectedError('dinozDoesNotBelongToUser', { statusCode: 403, params: { dinozId, userId } });
	}
	if (dinoz.life <= 0 || dinoz.state !== null || dinoz.concentration !== null) {
		throw new ExpectedError('mbegin.dinozUnavailable', { statusCode: 409, params: { dinozId } });
	}
	if (!dinoz.status.some(status => status.statusId === DinozStatusId.MONISL)) {
		throw new ExpectedError('mbegin.islandAccessRequired', { statusCode: 403, params: { dinozId } });
	}
	if (dinoz.placeId !== placeId) {
		throw new ExpectedError('mbegin.wrongLocation', { statusCode: 409, params: { dinozId, placeId } });
	}
}

function assertMbeginEnabled(): void {
	if (!gameConfig.world.activeFeatures.includes('monisl')) {
		throw new ExpectedError('dialogNotAvailable');
	}
}

function assertMbeginBreadDelivered(current: MbeginRead): void {
	if (!current.state.account.hotpanConsumedAt) {
		throw new ExpectedError('monisl.deliveryRequired', { statusCode: 403 });
	}
}

export async function canOfferMbeginTx(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number,
	now: Date
): Promise<boolean> {
	try {
		assertMbeginEnabled();
		await lockUserGameplayTransaction(tx, userId);
		await validateActionDinoz(tx, userId, dinozId, PlaceEnum.PORT_MONSTRUEUX);
		const current = await readMbeginTx(tx, userId, now);
		assertMbeginBreadDelivered(current);
		return (
			current.progression === MBEGIN_STAGE.NOT_STARTED &&
			current.state.account.mgard1 === true &&
			current.state.account.mgard2 === true
		);
	} catch (error) {
		if (error instanceof ExpectedError || error instanceof MonislScenarioStateError) return false;
		throw error;
	}
}

/** Authorizes a read or player action before exposing any account progress. */
export async function readMbeginJourneyTx(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number,
	placeId: number,
	now: Date
): Promise<MbeginView | null> {
	try {
		assertMbeginEnabled();
		await lockUserGameplayTransaction(tx, userId);
		await validateActionDinoz(tx, userId, dinozId, placeId);
		const current = await getMbeginViewTx(tx, userId, now);
		assertMbeginBreadDelivered(current);
		if (!current.guardPrerequisites.mgard1 || !current.guardPrerequisites.mgard2) return null;
		return current;
	} catch (error) {
		if (error instanceof ExpectedError || error instanceof MonislScenarioStateError) return null;
		throw error;
	}
}

/** Read both account rows in one query. The dungeon start caller already owns the gameplay lock. */
export async function hasCompletedMbeginForSewers(userId: string, now = new Date()): Promise<boolean> {
	const records = await prisma.userScenario.findMany({
		where: { userId, scenarioKey: { in: [MBEGIN_SCENARIO_KEY, 'monisl'] } },
		select: { scenarioKey: true, progression: true, state: true }
	});
	const progress = records.find(record => record.scenarioKey === MBEGIN_SCENARIO_KEY);
	const island = records.find(record => record.scenarioKey === 'monisl');
	if (progress?.progression !== MBEGIN_STAGE.COMPLETED || !island) return false;

	try {
		const state = parseMonislScenarioState(island.state);
		return (
			state.version === 2 &&
			Boolean(state.account.hotpanConsumedAt) &&
			state.account.mgard1 === true &&
			state.account.mgard2 === true &&
			validateMbeginProgressionCoherence(progress.progression, state, now).valid
		);
	} catch (error) {
		if (error instanceof MonislScenarioStateError) return false;
		throw error;
	}
}

async function writeMbeginProgressionTx(
	tx: Prisma.TransactionClient,
	userId: string,
	current: MbeginRead,
	from: number,
	to: number
): Promise<boolean> {
	if (current.exists) {
		const result = await tx.userScenario.updateMany({
			where: { userId, scenarioKey: MBEGIN_SCENARIO_KEY, progression: from },
			data: { progression: to }
		});
		return result.count === 1;
	}
	if (from !== MBEGIN_STAGE.NOT_STARTED) return false;
	const result = await tx.userScenario.createMany({
		data: [{ userId, scenarioKey: MBEGIN_SCENARIO_KEY, progression: to, tracking: 0 }],
		skipDuplicates: true
	});
	return result.count === 1;
}

/**
 * Applies a server-owned action. The caller owns the transaction; the
 * account advisory lock, mbegin row, and shared v2 state all use this same tx.
 */
export async function applyMbeginActionTx(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number,
	actionId: string,
	now: Date
): Promise<MbeginActionResult> {
	assertValidNow(now);
	const action = MBEGIN_ACTIONS.find(candidate => candidate.id === actionId);
	if (!action) throw new ExpectedError('mbegin.unknownAction', { statusCode: 400, params: { actionId } });
	if (!IMPLEMENTED_ACTIONS.has(action.id) || !isValidMbeginActionPath(action)) {
		throw new MonislScenarioStateError('invalid-transition');
	}
	for (let index = 0; index < action.path.length; index++) {
		const from = index === 0 ? action.from : action.path[index - 1];
		if (!isAllowedMbeginTransition(from, action.path[index])) {
			throw new MonislScenarioStateError('invalid-transition');
		}
	}

	if (action.id === 'start') assertMbeginEnabled();
	await lockUserGameplayTransaction(tx, userId);
	await validateActionDinoz(tx, userId, dinozId, action.placeId);
	const current = await readMbeginTx(tx, userId, now);
	if (action.id === 'start') assertMbeginBreadDelivered(current);
	if (action.requiresAccountFlags?.some(flag => current.state.account[flag] !== true)) {
		throw new ExpectedError('mbegin.guardPrerequisitesRequired', {
			statusCode: 409,
			params: { prerequisites: action.requiresAccountFlags }
		});
	}
	if (current.progression >= action.to) {
		return {
			kind: 'structurally-superseded',
			actionId: action.id,
			progression: current.progression,
			alreadyApplied: false
		};
	}
	if (current.progression !== action.from) {
		return { kind: 'conflict', actionId: action.id, progression: current.progression, reason: 'out-of-order' };
	}

	const readiness = evaluateMbeginAction({
		actionId: action.id,
		progression: current.progression,
		placeId: action.placeId,
		accountFlags: {
			mgard1: current.state.account.mgard1,
			mgard2: current.state.account.mgard2
		},
		waits: {
			firstWait: current.state.mbegin.waitTwoHoursStartedAt,
			secondWait: current.state.mbegin.waitOneHourStartedAt
		},
		now,
		metadataValid: true
	});
	if (readiness.status === 'not-ready') {
		if (readiness.reason === 'wait-pending' && action.timer?.kind === 'elapsed') {
			if (action.id !== 'finishFirstWait' && action.id !== 'finishSecondWait') {
				throw new MonislScenarioStateError('invalid-transition');
			}
			const timerId = action.timer.id === 'firstWait' ? 'mbeginFirstWait' : 'mbeginSecondWait';
			return {
				kind: 'wait-pending',
				actionId: action.id,
				timer: getMonislTimerStatus(current.stateSnapshot, timerId, now)
			};
		}
		throw new ExpectedError('mbegin.actionNotReady', {
			statusCode: 409,
			params: { actionId: action.id, reason: readiness.reason }
		});
	}
	if (readiness.status !== 'available') {
		throw new ExpectedError('mbegin.invalidState', { statusCode: 409, params: { actionId: action.id } });
	}

	const wroteProgression = await writeMbeginProgressionTx(tx, userId, current, action.from, action.to);
	if (!wroteProgression) {
		return { kind: 'conflict', actionId: action.id, progression: current.progression, reason: 'conditional-write' };
	}
	if (action.timer?.kind === 'start') {
		const timerId = action.timer.id === 'firstWait' ? 'mbeginFirstWait' : 'mbeginSecondWait';
		const timerResult = await startMonislMbeginTimerTx(tx, userId, timerId, now);
		if (timerResult.kind !== 'started') throw new MonislScenarioStateError('invalid-state');
	}
	if (action.id === 'start') {
		await patchMonislScenarioStateTx(
			tx,
			userId,
			{ mbegin: { startedAt: now.toISOString() } },
			{ preserveUpdatedAt: true }
		);
	}
	if (action.rewardXp !== undefined) {
		await applyMissionXpReward(tx, dinozId, action.rewardXp);
		await patchMonislScenarioStateTx(tx, userId, {
			mbegin: {
				completedAt: now.toISOString(),
				xpRecipientDinozId: dinozId,
				xpAwardedAt: now.toISOString()
			}
		});
	}

	const updated = await readMbeginTx(tx, userId, now);
	if (updated.progression !== action.to) {
		throw new MonislScenarioStateError('invalid-state');
	}
	return { kind: 'applied', actionId: action.id, from: action.from, to: action.to };
}

export const MBEGIN_IMPLEMENTED_ACTION_IDS = [...IMPLEMENTED_ACTIONS] as const;
export const MBEGIN_PROGRESS_INITIAL_STAGE = MBEGIN_STAGE.NOT_STARTED;
