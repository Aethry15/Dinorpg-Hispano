import { FighterType } from './fighterType.js';
import type { FightResult } from './fightResult.js';
import type { FightStep } from './fightStep.js';

type JsonRecord = Record<string, unknown>;
type Check = (value: unknown) => boolean;
const fighterTypes: ReadonlySet<unknown> = new Set(Object.values(FighterType));
const outcomes: ReadonlySet<unknown> = new Set(['victory', 'defeat', 'tie', 'timeout']);
const isRecord = (value: unknown): value is JsonRecord =>
	value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
const isId = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value);
const isString = (value: unknown): boolean => typeof value === 'string';
const isBoolean = (value: unknown): boolean => typeof value === 'boolean';
const list =
	(item: Check): Check =>
	value =>
		Array.isArray(value) && value.every(item);
const optional =
	(item: Check): Check =>
	value =>
		value === undefined || item(value);
const nullable =
	(item: Check): Check =>
	value =>
		value === null || item(value);

function shape(fields: Record<string, Check>): Check {
	return value => isRecord(value) && Object.entries(fields).every(([key, check]) => check(value[key]));
}

const isFighterType: Check = value => fighterTypes.has(value);
const stepFighterFields = { id: isId, name: isString, type: isFighterType, attacker: isBoolean };
const stepFighter = shape(stepFighterFields);
const fighterRecap = shape({
	...stepFighterFields,
	display: optional(isString),
	maxHp: isNumber,
	startingHp: isNumber,
	energy: isNumber,
	maxEnergy: isNumber,
	energyRecovery: isNumber
});
const fightText = (value: unknown): boolean =>
	isRecord(value) &&
	isString(value.text) &&
	(value.type === 'message' || value.type === 'announce' || (value.type === 'talk' && isId(value.speakerFid)));

const preparedFighter = shape({ fid: isId, statusList: list(isString) });
const byFid = shape({ fid: isId });
const byFighter = shape({ fighter: stepFighter });
const byDinoz = shape({ dinoz: stepFighter });
const withTarget = shape({ fighter: stepFighter, target: stepFighter });
const withTurn = shape({ fighter: stepFighter, delta: isNumber });
const withStatus = shape({ fighter: stepFighter, status: isString });
const withEnvironment = shape({ environment: isId });
const steps = {
	timeLimit: shape({ time: isNumber }),
	timeOut: shape({ delta: isNumber }),
	prepare: shape({ dinozList: list(preparedFighter), monsterList: list(preparedFighter) }),
	arrive: byFid,
	leave: byFighter,
	resist: byDinoz,
	hit: shape({
		fighter: stepFighter,
		target: stepFighter,
		damage: nullable(isNumber),
		critical: isBoolean,
		elements: list(isId)
	}),
	attemptHit: withTarget,
	death: byFighter,
	moveTo: shape({ fid: isId, tid: isId }),
	counter: shape({ fighter: stepFighter, opponent: stepFighter }),
	moveBack: byFid,
	survive: byDinoz,
	skillAnnounce: shape({ fid: isId, skill: isId }),
	skillActivate: shape({
		fid: isId,
		skill: isId,
		targets: list(shape({ tid: isId, damages: optional(nullable(isNumber)) }))
	}),
	skillExpire: shape({ dinoz: stepFighter, skill: isId }),
	notify: shape({ fids: list(isId), notification: isId }),
	looseHp: shape({ fid: isId, hp: isNumber, fx: isId }),
	heal: shape({ fighter: stepFighter, hp: isNumber, fx: isId }),
	addStatus: withStatus,
	removeStatus: withStatus,
	itemUse: shape({ fighter: stepFighter, itemId: isId }),
	activateEnvironment: withEnvironment,
	expireEnvironment: withEnvironment,
	setCostume: shape({ fighter: stepFighter, costume: isString }),
	removeCostume: byFighter,
	hypnotize: withTarget,
	endHypnosis: shape({ fighter: stepFighter, ally: stepFighter }),
	gainEnergy: shape({ fighter: stepFighter, energy: isNumber }),
	reduceEnergy: byFighter,
	loseSphere: shape({ fighter: stepFighter, element: isId }),
	disabledItems: shape({ fighter: stepFighter, items: list(isId) }),
	stealGold: shape({ fighter: stepFighter, target: stepFighter, gold: isNumber }),
	cursed: byFighter,
	revive: byFighter,
	newTurn: withTurn,
	statusTurn: withTurn,
	tired: byFighter,
	flip: byFid,
	anim: shape({ fid: isId, anim: isString }),
	attach: shape({ fid: isId, fx: isString }),
	loseCostume: shape({ fid: isId, currentHp: isNumber }),
	fightText: shape({ text: fightText }),
	aura: shape({ fid: isId, type: isId, color: isString })
} satisfies Record<FightStep['action'], Check>;

const fightStep: Check = value =>
	isRecord(value) &&
	typeof value.action === 'string' &&
	Object.hasOwn(steps, value.action) &&
	steps[value.action as FightStep['action']](value);

const mapId: Check = value => typeof value === 'string' && /^[a-z][a-z0-9]*_(0|[1-9][0-9]*)$/.test(value);
const dungeonContext = shape({ leaderDinozId: isId, mapId });
const reequipItems = list(shape({ itemId: isId, count: isNumber }));
const fightResult = shape({
	fighters: list(fighterRecap),
	goldEarned: isNumber,
	xpEarned: isNumber,
	levelUp: isBoolean,
	totalHpLost: isNumber,
	result: isBoolean,
	history: list(fightStep),
	hpLost: list(shape({ id: isId, hpLost: isNumber })),
	itemsUsed: list(shape({ id: isId, itemsUsed: list(isId) })),
	place: isId,
	startText: optional(fightText),
	endText: optional(fightText),
	dungeonReturn: optional(dungeonContext),
	dialogReturn: optional(shape({ dialogId: isString, phaseId: isString })),
	background: optional(isString),
	itemWon: optional(isId),
	itemWonQuantity: optional(isNumber),
	eventItems: optional(reequipItems),
	statusReward: optional(isId),
	bothStand: optional(isBoolean),
	autoReequipped: optional(reequipItems),
	missingReequip: optional(reequipItems),
	monsterHuntLoot: optional(
		list(shape({ lootKey: isString, nameKey: isString, icon: nullable(isString), points: isNumber, count: isNumber }))
	)
});

/** Validate a stored public result without interpreting an absent legacy outcome or changing the record. */
export function isPlayableFightReceipt(value: unknown): value is FightResult {
	if (!isRecord(value) || !fightResult(value)) return false;
	// The stored families have no payload-version field. An explicit unsupported marker is not legacy.
	if (['version', 'receiptVersion', 'schemaVersion'].some(key => Object.hasOwn(value, key))) return false;
	return value.outcome === undefined || (outcomes.has(value.outcome) && value.result === (value.outcome === 'victory'));
}

export function isBoundMtFightReceipt(
	value: unknown,
	leaderDinozId: number,
	expectedMapId?: string
): value is FightResult & { dungeonReturn: NonNullable<FightResult['dungeonReturn']> } {
	return (
		isPlayableFightReceipt(value) &&
		value.dungeonReturn?.leaderDinozId === leaderDinozId &&
		(expectedMapId === undefined || value.dungeonReturn.mapId === expectedMapId)
	);
}
