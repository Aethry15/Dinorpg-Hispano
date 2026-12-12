import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { defineScenario } from '../scenario.js';

export const MBEGIN_SCENARIO_KEY = 'mbegin' as const;

/** Ordered objective markers from the historical monsters.xml mission block. */
export const MBEGIN_STAGE = {
	NOT_STARTED: 0,
	REACH_PORT: 1,
	RECEIVE_FIRST_INSTRUCTIONS: 2,
	PICK_UP_OUTBOUND_BRIEFCASE: 3,
	REACH_MARKET: 4,
	REQUEST_FIRST_WAIT: 5,
	COMPLETE_FIRST_WAIT: 6,
	REQUEST_SECOND_WAIT: 7,
	COMPLETE_SECOND_WAIT: 8,
	RECEIVE_RETURN_INSTRUCTIONS: 9,
	PICK_UP_RETURN_BRIEFCASE: 10,
	RETURN_TO_PORT: 11,
	HAND_BACK_BRIEFCASE: 12,
	COMPLETED: 13
} as const;

export type MbeginStage = (typeof MBEGIN_STAGE)[keyof typeof MBEGIN_STAGE];
export type MbeginWaitId = 'firstWait' | 'secondWait';

export type MbeginObjective = {
	stage: Exclude<MbeginStage, 0>;
	kind: 'goto' | 'talk' | 'action' | 'wait' | 'end';
	target: string;
	place: 'mport' | 'marche';
	wait?: {
		id: MbeginWaitId;
		durationHours: 2 | 1;
		historicalAttribute: 3 | 2;
	};
};

/**
 * One entry per ordered goto/talk/action/end marker in the historical XML.
 * Wait attributes are retained as provenance; Hispano's approved durations
 * are 2 hours and 1 hour and do not claim to reproduce GAction.wait semantics.
 */
export const MBEGIN_OBJECTIVES = [
	{ stage: MBEGIN_STAGE.REACH_PORT, kind: 'goto', target: 'mport', place: 'mport' },
	{ stage: MBEGIN_STAGE.RECEIVE_FIRST_INSTRUCTIONS, kind: 'talk', target: 'Hombre raro', place: 'mport' },
	{ stage: MBEGIN_STAGE.PICK_UP_OUTBOUND_BRIEFCASE, kind: 'action', target: 'Maletín Negro', place: 'mport' },
	{ stage: MBEGIN_STAGE.REACH_MARKET, kind: 'goto', target: 'marche', place: 'marche' },
	{ stage: MBEGIN_STAGE.REQUEST_FIRST_WAIT, kind: 'talk', target: 'Hombre raro', place: 'marche' },
	{
		stage: MBEGIN_STAGE.COMPLETE_FIRST_WAIT,
		kind: 'wait',
		target: 'Esperar...',
		place: 'marche',
		wait: { id: 'firstWait', durationHours: 2, historicalAttribute: 3 }
	},
	{ stage: MBEGIN_STAGE.REQUEST_SECOND_WAIT, kind: 'talk', target: 'Hombre raro', place: 'marche' },
	{
		stage: MBEGIN_STAGE.COMPLETE_SECOND_WAIT,
		kind: 'wait',
		target: 'Esperar...',
		place: 'marche',
		wait: { id: 'secondWait', durationHours: 1, historicalAttribute: 2 }
	},
	{ stage: MBEGIN_STAGE.RECEIVE_RETURN_INSTRUCTIONS, kind: 'talk', target: 'Hombre raro', place: 'marche' },
	{ stage: MBEGIN_STAGE.PICK_UP_RETURN_BRIEFCASE, kind: 'action', target: 'Maletín Negro', place: 'marche' },
	{ stage: MBEGIN_STAGE.RETURN_TO_PORT, kind: 'goto', target: 'mport', place: 'mport' },
	{ stage: MBEGIN_STAGE.HAND_BACK_BRIEFCASE, kind: 'talk', target: 'Hombre raro', place: 'mport' },
	{ stage: MBEGIN_STAGE.COMPLETED, kind: 'end', target: 'end', place: 'mport' }
] as const satisfies readonly MbeginObjective[];

export type MbeginTransition = {
	from: MbeginStage;
	to: MbeginStage;
	startWait?: MbeginWaitId;
	complete?: true;
};

/** Only forward-by-one progression is defined; writes are implemented later. */
export const MBEGIN_ALLOWED_TRANSITIONS = [
	{ from: MBEGIN_STAGE.NOT_STARTED, to: MBEGIN_STAGE.REACH_PORT },
	{ from: MBEGIN_STAGE.REACH_PORT, to: MBEGIN_STAGE.RECEIVE_FIRST_INSTRUCTIONS },
	{ from: MBEGIN_STAGE.RECEIVE_FIRST_INSTRUCTIONS, to: MBEGIN_STAGE.PICK_UP_OUTBOUND_BRIEFCASE },
	{ from: MBEGIN_STAGE.PICK_UP_OUTBOUND_BRIEFCASE, to: MBEGIN_STAGE.REACH_MARKET },
	{ from: MBEGIN_STAGE.REACH_MARKET, to: MBEGIN_STAGE.REQUEST_FIRST_WAIT, startWait: 'firstWait' },
	{ from: MBEGIN_STAGE.REQUEST_FIRST_WAIT, to: MBEGIN_STAGE.COMPLETE_FIRST_WAIT },
	{ from: MBEGIN_STAGE.COMPLETE_FIRST_WAIT, to: MBEGIN_STAGE.REQUEST_SECOND_WAIT, startWait: 'secondWait' },
	{ from: MBEGIN_STAGE.REQUEST_SECOND_WAIT, to: MBEGIN_STAGE.COMPLETE_SECOND_WAIT },
	{ from: MBEGIN_STAGE.COMPLETE_SECOND_WAIT, to: MBEGIN_STAGE.RECEIVE_RETURN_INSTRUCTIONS },
	{ from: MBEGIN_STAGE.RECEIVE_RETURN_INSTRUCTIONS, to: MBEGIN_STAGE.PICK_UP_RETURN_BRIEFCASE },
	{ from: MBEGIN_STAGE.PICK_UP_RETURN_BRIEFCASE, to: MBEGIN_STAGE.RETURN_TO_PORT },
	{ from: MBEGIN_STAGE.RETURN_TO_PORT, to: MBEGIN_STAGE.HAND_BACK_BRIEFCASE },
	{ from: MBEGIN_STAGE.HAND_BACK_BRIEFCASE, to: MBEGIN_STAGE.COMPLETED, complete: true }
] as const satisfies readonly MbeginTransition[];

export const MBEGIN_XP_REWARD = 5;
export const MBEGIN_FIRST_START_PREREQUISITES = ['mgard1', 'mgard2'] as const;

export type MbeginActionId =
	| 'start'
	| 'instructions'
	| 'takeBriefcase'
	| 'askCousin'
	| 'finishFirstWait'
	| 'askAgain'
	| 'finishSecondWait'
	| 'returnInstructions'
	| 'takeReturnBriefcase'
	| 'handBack';

export type MbeginNarrativeAction = {
	id: MbeginActionId;
	from: MbeginStage;
	to: MbeginStage;
	path: readonly MbeginStage[];
	placeId: PlaceEnum;
	requiresAccountFlags?: typeof MBEGIN_FIRST_START_PREREQUISITES;
	timer?:
		| { kind: 'start'; id: MbeginWaitId; durationHours: 2 | 1 }
		| { kind: 'elapsed'; id: MbeginWaitId; durationHours: 2 | 1 };
	rewardXp?: typeof MBEGIN_XP_REWARD;
};

/** Server-owned structural actions. This table does not perform persistence or consume resources. */
export const MBEGIN_ACTIONS: readonly MbeginNarrativeAction[] = [
	{
		id: 'start',
		from: 0,
		to: 1,
		path: [1],
		placeId: PlaceEnum.PORT_MONSTRUEUX,
		requiresAccountFlags: MBEGIN_FIRST_START_PREREQUISITES
	},
	{ id: 'instructions', from: 1, to: 2, path: [2], placeId: PlaceEnum.PORT_MONSTRUEUX },
	{ id: 'takeBriefcase', from: 2, to: 3, path: [3], placeId: PlaceEnum.PORT_MONSTRUEUX },
	{
		id: 'askCousin',
		from: 3,
		to: 5,
		path: [4, 5],
		placeId: PlaceEnum.PLACE_DU_MARCHE,
		timer: { kind: 'start', id: 'firstWait', durationHours: 2 }
	},
	{
		id: 'finishFirstWait',
		from: 5,
		to: 6,
		path: [6],
		placeId: PlaceEnum.PLACE_DU_MARCHE,
		timer: { kind: 'elapsed', id: 'firstWait', durationHours: 2 }
	},
	{
		id: 'askAgain',
		from: 6,
		to: 7,
		path: [7],
		placeId: PlaceEnum.PLACE_DU_MARCHE,
		timer: { kind: 'start', id: 'secondWait', durationHours: 1 }
	},
	{
		id: 'finishSecondWait',
		from: 7,
		to: 8,
		path: [8],
		placeId: PlaceEnum.PLACE_DU_MARCHE,
		timer: { kind: 'elapsed', id: 'secondWait', durationHours: 1 }
	},
	{ id: 'returnInstructions', from: 8, to: 9, path: [9], placeId: PlaceEnum.PLACE_DU_MARCHE },
	{ id: 'takeReturnBriefcase', from: 9, to: 10, path: [10], placeId: PlaceEnum.PLACE_DU_MARCHE },
	{
		id: 'handBack',
		from: 10,
		to: 13,
		path: [11, 12, 13],
		placeId: PlaceEnum.PORT_MONSTRUEUX,
		rewardXp: MBEGIN_XP_REWARD
	}
];

export type MbeginActionReadiness =
	| { status: 'available'; action: MbeginNarrativeAction }
	| {
			status: 'not-ready';
			action: MbeginNarrativeAction;
			reason: 'wrong-location' | 'missing-prerequisite' | 'wait-pending';
	  }
	| { status: 'structurally-superseded'; action: MbeginNarrativeAction; alreadyApplied: false }
	| { status: 'out-of-order'; action: MbeginNarrativeAction; reason: 'stage-before-action' | 'partial-action-path' }
	| { status: 'invalid-state'; reason: 'unknown-action' | 'invalid-stage' | 'invalid-metadata' | 'invalid-clock' };

export type MbeginActionReadinessInput = {
	actionId: string;
	progression: number;
	placeId: PlaceEnum;
	accountFlags?: Partial<Record<(typeof MBEGIN_FIRST_START_PREREQUISITES)[number], boolean>>;
	waits?: Partial<Record<MbeginWaitId, string>>;
	now: Date;
	metadataValid: boolean;
};

const MBEGIN_WAIT_DURATION_MS = { firstWait: 2 * 60 * 60 * 1000, secondWait: 60 * 60 * 1000 } as const;

export function hasMbeginWaitElapsed(startedAt: string | undefined, id: MbeginWaitId, now: Date): boolean {
	if (!startedAt || !Number.isFinite(now.getTime())) return false;
	const startTime = Date.parse(startedAt);
	return Number.isFinite(startTime) && now.getTime() > startTime + MBEGIN_WAIT_DURATION_MS[id];
}

/** Pure readiness check; it never writes progress, timers, inventory, or rewards. */
export function evaluateMbeginAction(input: MbeginActionReadinessInput): MbeginActionReadiness {
	const action = MBEGIN_ACTIONS.find(candidate => candidate.id === input.actionId);
	if (!action) return { status: 'invalid-state', reason: 'unknown-action' };
	if (!isMbeginStage(input.progression)) return { status: 'invalid-state', reason: 'invalid-stage' };
	if (!input.metadataValid) return { status: 'invalid-state', reason: 'invalid-metadata' };
	if (!Number.isFinite(input.now.getTime())) return { status: 'invalid-state', reason: 'invalid-clock' };
	if (input.progression >= action.to) return { status: 'structurally-superseded', action, alreadyApplied: false };
	if (input.progression !== action.from) {
		return {
			status: 'out-of-order',
			action,
			reason: input.progression < action.from ? 'stage-before-action' : 'partial-action-path'
		};
	}
	if (input.placeId !== action.placeId) return { status: 'not-ready', action, reason: 'wrong-location' };
	if (action.requiresAccountFlags?.some(flag => input.accountFlags?.[flag] !== true)) {
		return { status: 'not-ready', action, reason: 'missing-prerequisite' };
	}
	if (
		action.timer?.kind === 'elapsed' &&
		!hasMbeginWaitElapsed(input.waits?.[action.timer.id], action.timer.id, input.now)
	) {
		return { status: 'not-ready', action, reason: 'wait-pending' };
	}
	return { status: 'available', action };
}

export function isValidMbeginActionPath(action: MbeginNarrativeAction): boolean {
	return (
		action.path.length > 0 &&
		action.path[0] === action.from + 1 &&
		action.path.at(-1) === action.to &&
		action.path.every((stage, index) => stage === action.from + index + 1)
	);
}

export function isMbeginStage(value: number): value is MbeginStage {
	return Number.isInteger(value) && value >= MBEGIN_STAGE.NOT_STARTED && value <= MBEGIN_STAGE.COMPLETED;
}

export function isAllowedMbeginTransition(from: number, to: number): boolean {
	return MBEGIN_ALLOWED_TRANSITIONS.some(transition => transition.from === from && transition.to === to);
}

export const mbeginScenario = defineScenario({
	key: MBEGIN_SCENARIO_KEY,
	sid: 11,
	nameKey: 'scenarios.mbegin.name',
	maxProgression: MBEGIN_STAGE.COMPLETED
});
