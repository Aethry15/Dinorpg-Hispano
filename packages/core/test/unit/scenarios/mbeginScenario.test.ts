import { describe, expect, it } from 'vitest';

import { PlaceEnum } from '../../../src/models/enums/PlaceEnum.js';
import {
	evaluateMbeginAction,
	hasMbeginWaitElapsed,
	isAllowedMbeginTransition,
	isMbeginStage,
	isValidMbeginActionPath,
	MBEGIN_ACTIONS,
	MBEGIN_ALLOWED_TRANSITIONS,
	MBEGIN_FIRST_START_PREREQUISITES,
	MBEGIN_OBJECTIVES,
	MBEGIN_SCENARIO_KEY,
	MBEGIN_STAGE,
	MBEGIN_XP_REWARD
} from '../../../src/models/scenarios/data/mbeginScenario.js';
import { getScenarioDefinition } from '../../../src/models/scenarios/scenarioList.js';

describe('mbegin scenario structure', () => {
	it('registers a distinct account scenario with the complete stage range', () => {
		const scenario = getScenarioDefinition(MBEGIN_SCENARIO_KEY);
		expect(scenario).toMatchObject({ key: 'mbegin', sid: 11, maxProgression: MBEGIN_STAGE.COMPLETED });
		expect(scenario.key).not.toBe('monisl');
	});

	it('uses stage zero as the not-started value and stage thirteen as completion', () => {
		expect(MBEGIN_STAGE.NOT_STARTED).toBe(0);
		expect(MBEGIN_STAGE.COMPLETED).toBe(13);
		expect(isMbeginStage(MBEGIN_STAGE.NOT_STARTED)).toBe(true);
		expect(isMbeginStage(MBEGIN_STAGE.COMPLETED)).toBe(true);
	});

	it('lists the thirteen historical objective markers in order', () => {
		expect(MBEGIN_OBJECTIVES).toHaveLength(13);
		expect(MBEGIN_OBJECTIVES.map(objective => objective.stage)).toEqual(
			Array.from({ length: 13 }, (_, index) => index + 1)
		);
		expect(MBEGIN_OBJECTIVES.map(objective => objective.kind)).toEqual([
			'goto',
			'talk',
			'action',
			'goto',
			'talk',
			'wait',
			'talk',
			'wait',
			'talk',
			'action',
			'goto',
			'talk',
			'end'
		]);
	});

	it('preserves the two approved timers and records the historical XML values only as provenance', () => {
		expect(MBEGIN_OBJECTIVES[5]?.wait).toEqual({ id: 'firstWait', durationHours: 2, historicalAttribute: 3 });
		expect(MBEGIN_OBJECTIVES[7]?.wait).toEqual({ id: 'secondWait', durationHours: 1, historicalAttribute: 2 });
	});

	it('records the guard conversation prerequisites and the approved XP reward', () => {
		expect(MBEGIN_FIRST_START_PREREQUISITES).toEqual(['mgard1', 'mgard2']);
		expect(MBEGIN_XP_REWARD).toBe(5);
	});

	it('declares exactly the consecutive forward transitions and the two timer-entry points', () => {
		expect(MBEGIN_ALLOWED_TRANSITIONS).toHaveLength(13);
		for (let stage = 0; stage < MBEGIN_STAGE.COMPLETED; stage++) {
			expect(isAllowedMbeginTransition(stage, stage + 1)).toBe(true);
		}
		expect(MBEGIN_ALLOWED_TRANSITIONS.filter(transition => transition.startWait)).toEqual([
			{ from: MBEGIN_STAGE.REACH_MARKET, to: MBEGIN_STAGE.REQUEST_FIRST_WAIT, startWait: 'firstWait' },
			{ from: MBEGIN_STAGE.COMPLETE_FIRST_WAIT, to: MBEGIN_STAGE.REQUEST_SECOND_WAIT, startWait: 'secondWait' }
		]);
	});

	it('marks only the terminal transition as completion', () => {
		expect(MBEGIN_ALLOWED_TRANSITIONS.filter(transition => transition.complete)).toEqual([
			{ from: MBEGIN_STAGE.HAND_BACK_BRIEFCASE, to: MBEGIN_STAGE.COMPLETED, complete: true }
		]);
	});

	it('rejects negative stages', () => {
		expect(isMbeginStage(-1)).toBe(false);
	});

	it('rejects stages beyond the terminal value', () => {
		expect(isMbeginStage(MBEGIN_STAGE.COMPLETED + 1)).toBe(false);
	});

	it('rejects non-integer stages', () => {
		expect(isMbeginStage(1.5)).toBe(false);
	});

	it('rejects forward jumps that skip an objective', () => {
		expect(isAllowedMbeginTransition(MBEGIN_STAGE.REACH_PORT, MBEGIN_STAGE.PICK_UP_OUTBOUND_BRIEFCASE)).toBe(false);
	});

	it('rejects transitions to an earlier stage', () => {
		expect(isAllowedMbeginTransition(MBEGIN_STAGE.RECEIVE_FIRST_INSTRUCTIONS, MBEGIN_STAGE.REACH_PORT)).toBe(false);
	});

	it('rejects transitions to the same stage', () => {
		expect(isAllowedMbeginTransition(MBEGIN_STAGE.REACH_PORT, MBEGIN_STAGE.REACH_PORT)).toBe(false);
	});

	it('does not declare a transition out of the completed stage', () => {
		expect(MBEGIN_ALLOWED_TRANSITIONS.some(transition => transition.from === MBEGIN_STAGE.COMPLETED)).toBe(false);
	});

	it('keeps the absent-row starting value independent from monisl progression', () => {
		expect(MBEGIN_STAGE.NOT_STARTED).toBe(0);
		expect(MBEGIN_SCENARIO_KEY).not.toBe('monisl');
	});

	it('keeps timed objectives as explicit ordered stages rather than automatic timer transitions', () => {
		expect(MBEGIN_OBJECTIVES.filter(objective => objective.kind === 'wait').map(objective => objective.stage)).toEqual([
			MBEGIN_STAGE.COMPLETE_FIRST_WAIT,
			MBEGIN_STAGE.COMPLETE_SECOND_WAIT
		]);
		expect(isAllowedMbeginTransition(MBEGIN_STAGE.REQUEST_FIRST_WAIT, MBEGIN_STAGE.COMPLETE_FIRST_WAIT)).toBe(true);
		expect(isAllowedMbeginTransition(MBEGIN_STAGE.REQUEST_SECOND_WAIT, MBEGIN_STAGE.COMPLETE_SECOND_WAIT)).toBe(true);
	});

	it('references the existing versioned timer namespace without redefining its storage contract', () => {
		expect(
			MBEGIN_OBJECTIVES.filter(objective => objective.kind === 'wait').map(objective => objective.wait?.id)
		).toEqual(['firstWait', 'secondWait']);
	});

	it('does not add an activation flag or generic mission definition', () => {
		const scenario = getScenarioDefinition(MBEGIN_SCENARIO_KEY);
		expect(scenario).not.toHaveProperty('activeFeature');
		expect(scenario).not.toHaveProperty('goals');
	});

	it('defines the ten server-owned actions with valid paths and existing place identifiers', () => {
		expect(MBEGIN_ACTIONS).toHaveLength(10);
		expect(MBEGIN_ACTIONS.map(({ id, from, to, placeId }) => [id, from, to, placeId])).toEqual([
			['start', 0, 1, PlaceEnum.PORT_MONSTRUEUX],
			['instructions', 1, 2, PlaceEnum.PORT_MONSTRUEUX],
			['takeBriefcase', 2, 3, PlaceEnum.PORT_MONSTRUEUX],
			['askCousin', 3, 5, PlaceEnum.PLACE_DU_MARCHE],
			['finishFirstWait', 5, 6, PlaceEnum.PLACE_DU_MARCHE],
			['askAgain', 6, 7, PlaceEnum.PLACE_DU_MARCHE],
			['finishSecondWait', 7, 8, PlaceEnum.PLACE_DU_MARCHE],
			['returnInstructions', 8, 9, PlaceEnum.PLACE_DU_MARCHE],
			['takeReturnBriefcase', 9, 10, PlaceEnum.PLACE_DU_MARCHE],
			['handBack', 10, 13, PlaceEnum.PORT_MONSTRUEUX]
		]);
		expect(MBEGIN_ACTIONS.every(isValidMbeginActionPath)).toBe(true);
		expect(MBEGIN_ACTIONS.find(action => action.id === 'askCousin')?.path).toEqual([4, 5]);
		expect(MBEGIN_ACTIONS.find(action => action.id === 'handBack')?.path).toEqual([11, 12, 13]);
	});

	it('declares prerequisites, explicit timer behavior, and the terminal XP reward', () => {
		expect(MBEGIN_ACTIONS[0]?.requiresAccountFlags).toEqual(['mgard1', 'mgard2']);
		expect(MBEGIN_ACTIONS.find(action => action.id === 'askCousin')?.timer).toEqual({
			kind: 'start',
			id: 'firstWait',
			durationHours: 2
		});
		expect(MBEGIN_ACTIONS.find(action => action.id === 'finishFirstWait')?.timer).toEqual({
			kind: 'elapsed',
			id: 'firstWait',
			durationHours: 2
		});
		expect(MBEGIN_ACTIONS.find(action => action.id === 'askAgain')?.timer).toEqual({
			kind: 'start',
			id: 'secondWait',
			durationHours: 1
		});
		expect(MBEGIN_ACTIONS.find(action => action.id === 'finishSecondWait')?.timer).toEqual({
			kind: 'elapsed',
			id: 'secondWait',
			durationHours: 1
		});
		expect(MBEGIN_ACTIONS.find(action => action.id === 'handBack')?.rewardXp).toBe(5);
	});

	it('uses strict timer expiry: exact deadline is pending and the next millisecond is elapsed', () => {
		const startedAt = '2026-01-01T00:00:00.000Z';
		expect(hasMbeginWaitElapsed(startedAt, 'firstWait', new Date('2026-01-01T02:00:00.000Z'))).toBe(false);
		expect(hasMbeginWaitElapsed(startedAt, 'firstWait', new Date('2026-01-01T02:00:00.001Z'))).toBe(true);
		expect(hasMbeginWaitElapsed(undefined, 'secondWait', new Date('2026-01-01T03:00:00Z'))).toBe(false);
	});

	it('reports readiness blockers for location, prerequisites, and timer expiry', () => {
		const common = { now: new Date('2026-01-01T03:00:00Z'), metadataValid: true };
		expect(
			evaluateMbeginAction({
				...common,
				actionId: 'start',
				progression: 0,
				placeId: PlaceEnum.PORT_MONSTRUEUX,
				accountFlags: { mgard1: true }
			})
		).toMatchObject({ status: 'not-ready', reason: 'missing-prerequisite' });
		expect(
			evaluateMbeginAction({
				...common,
				actionId: 'start',
				progression: 0,
				placeId: PlaceEnum.PLACE_DU_MARCHE,
				accountFlags: { mgard1: true, mgard2: true }
			})
		).toMatchObject({ status: 'not-ready', reason: 'wrong-location' });
		expect(
			evaluateMbeginAction({
				...common,
				actionId: 'finishFirstWait',
				progression: 5,
				placeId: PlaceEnum.PLACE_DU_MARCHE,
				waits: { firstWait: '2026-01-01T01:00:00Z' }
			})
		).toMatchObject({ status: 'not-ready', reason: 'wait-pending' });
	});

	it('distinguishes available, superseded, out-of-order, and invalid states without claiming idempotence', () => {
		const base = { placeId: PlaceEnum.PORT_MONSTRUEUX, now: new Date('2026-01-01T00:00:00Z'), metadataValid: true };
		expect(
			evaluateMbeginAction({ ...base, actionId: 'start', progression: 0, accountFlags: { mgard1: true, mgard2: true } })
		).toMatchObject({ status: 'available' });
		expect(evaluateMbeginAction({ ...base, actionId: 'instructions', progression: 3 })).toMatchObject({
			status: 'structurally-superseded',
			alreadyApplied: false
		});
		expect(evaluateMbeginAction({ ...base, actionId: 'instructions', progression: 0 })).toMatchObject({
			status: 'out-of-order',
			reason: 'stage-before-action'
		});
		expect(evaluateMbeginAction({ ...base, actionId: 'start', progression: 99 })).toMatchObject({
			status: 'invalid-state',
			reason: 'invalid-stage'
		});
		expect(evaluateMbeginAction({ ...base, actionId: 'not-an-action', progression: 0 })).toMatchObject({
			status: 'invalid-state',
			reason: 'unknown-action'
		});
		expect(evaluateMbeginAction({ ...base, actionId: 'start', progression: 0, metadataValid: false })).toMatchObject({
			status: 'invalid-state',
			reason: 'invalid-metadata'
		});
	});

	it('does not call an intermediate stage of a compound action already applied', () => {
		expect(
			evaluateMbeginAction({
				actionId: 'askCousin',
				progression: 4,
				placeId: PlaceEnum.PLACE_DU_MARCHE,
				now: new Date('2026-01-01T00:00:00Z'),
				metadataValid: true
			})
		).toMatchObject({ status: 'out-of-order', reason: 'partial-action-path' });
	});
});
