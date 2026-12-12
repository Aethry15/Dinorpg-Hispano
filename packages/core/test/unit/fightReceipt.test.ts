import { describe, expect, it } from 'vitest';

import { PlaceEnum } from '../../src/models/enums/PlaceEnum.js';
import { FighterType } from '../../src/models/fight/fighterType.js';
import { isBoundMtFightReceipt, isPlayableFightReceipt } from '../../src/models/fight/fightReceipt.js';
import type { FightResult } from '../../src/models/fight/fightResult.js';
import { AuraFxType, LifeEffect } from '../../src/models/fight/transpiler.js';

const attacker = {
	id: 1,
	type: FighterType.DINOZ,
	name: 'Attacker',
	attacker: true
};
const captured = {
	id: 2,
	type: FighterType.MONSTER,
	name: 'minimouk',
	attacker: false
};
const historical: FightResult = {
	result: false,
	goldEarned: -3,
	xpEarned: 0,
	levelUp: false,
	totalHpLost: 8,
	hpLost: [{ id: 1, hpLost: 8 }],
	itemsUsed: [{ id: 1, itemsUsed: [] }],
	place: PlaceEnum.DINOVILLE,
	fighters: [
		{ ...attacker, display: 'dinoz:test', maxHp: 60, startingHp: 60, energy: 8, maxEnergy: 10, energyRecovery: 1 },
		{ ...captured, display: undefined, maxHp: 20, startingHp: 20, energy: 4, maxEnergy: 10, energyRecovery: 0 }
	],
	history: [
		{ action: 'hit', fighter: attacker, target: captured, damage: 8, critical: false, elements: [] },
		{ action: 'hypnotize', fighter: attacker, target: captured },
		{ action: 'aura', type: AuraFxType.Line, fid: 2, color: '0x008080' },
		{ action: 'heal', fighter: captured, hp: 4, fx: LifeEffect.Heal }
	]
};

describe('stored fight result formats', () => {
	it('accepts a historical result without optional fields or an inferred outcome', () => {
		const record = structuredClone(historical);
		const original = JSON.stringify(record);
		expect(isPlayableFightReceipt(record)).toBe(true);
		expect(JSON.stringify(record)).toBe(original);
		expect(record.outcome).toBeUndefined();
	});

	it('accepts a complete historical summary with no usable animation steps', () => {
		expect(isPlayableFightReceipt({ ...historical, history: [] })).toBe(true);
	});

	it('accepts the original optional presentation fields when populated with compatible values', () => {
		const receipt = {
			...historical,
			dialogReturn: { dialogId: 'war', phaseId: 'ending' },
			itemWon: 1,
			itemWonQuantity: 2,
			statusReward: 1,
			bothStand: false,
			autoReequipped: [{ itemId: 1, count: 2 }],
			missingReequip: []
		};
		const before = JSON.stringify(receipt);
		expect(isPlayableFightReceipt(receipt)).toBe(true);
		expect(JSON.stringify(receipt)).toBe(before);
	});

	it.each([
		['victory', true],
		['defeat', false],
		['tie', false],
		['timeout', false]
	] as const)('preserves an explicit %s outcome with its verified boolean', (outcome, result) => {
		expect(isPlayableFightReceipt({ ...historical, outcome, result })).toBe(true);
	});

	it.each([
		['sparse outcome only', { result: true }],
		['incompatible version', { ...historical, receiptVersion: 2 }],
		['incompatible outcome', { ...historical, outcome: 'unfinished' }],
		['contradictory outcome', { ...historical, outcome: 'victory' }],
		['invalid history element', { ...historical, history: [{ action: 'hit', damage: 8 }] }],
		['unknown history action', { ...historical, history: [{ action: 'unimplemented' }] }],
		['invalid fighter', { ...historical, fighters: [null] }],
		['invalid item list', { ...historical, itemsUsed: [{ id: 1, itemsUsed: ['potion'] }] }],
		['invalid automatic reequip list', { ...historical, autoReequipped: 'item' }],
		['invalid missing reequip entry', { ...historical, missingReequip: [null] }],
		['invalid item award', { ...historical, itemWon: 'potion' }],
		['invalid dialogue continuation', { ...historical, dialogReturn: { phaseId: 'end' } }]
	])('forbids presenting a %s as a combat result', (_name, value) => {
		expect(isPlayableFightReceipt(value)).toBe(false);
	});

	it('requires a coherent return context for durable MT receipts', () => {
		const record = { ...historical, dungeonReturn: { leaderDinozId: 1, mapId: 'stepp_0' } };
		expect(isBoundMtFightReceipt(record, 1, 'stepp_0')).toBe(true);
		expect(isBoundMtFightReceipt(record, 2, 'stepp_0')).toBe(false);
		expect(isBoundMtFightReceipt(record, 1, 'stepp_1')).toBe(false);
		expect(isBoundMtFightReceipt(historical, 1)).toBe(false);
	});
});
