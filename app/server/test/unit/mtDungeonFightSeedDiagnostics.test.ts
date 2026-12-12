import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { expect, it, vi } from 'vitest';

import { calculateFightVsMonsters } from '../../src/utils/fight/calculateFightVsMonsters.js';
import type { DinozToGetFighter } from '../../src/utils/fight/fight.mapper.js';

vi.mock(import('@dinorpg/core/utils/fightConstants.js'), async importOriginal => ({
	...(await importOriginal()),
	OVERTIME_START_TURN: 0,
	MAX_FIGHT_TURNS: 1
}));

const seed = 'synthetic-j15b-diagnostic-fixture';
const place = PlaceEnum.CONFINS_DES_STEPPES;
const user = { id: 'synthetic-owner', cooker: false };
const opponent = { ...monsterList[Monster.GOUPIGNON], hp: 1000 };

function resolveFight(privateFightSeed?: true, life = 1000) {
	const fighter: DinozToGetFighter = {
		id: 1,
		userId: user.id,
		name: 'Synthetic Dinoz',
		display: 'st00000000000000',
		life,
		maxLife: 1000,
		level: 10,
		nbrUpFire: 3,
		nbrUpWood: 3,
		nbrUpWater: 3,
		nbrUpLightning: 3,
		nbrUpAir: 3,
		items: [],
		skills: [],
		status: [],
		catches: []
	};
	return calculateFightVsMonsters([fighter], user, place, [opponent], seed, undefined, { privateFightSeed });
}

it('omits only the private seed from overtime and turn-limit diagnostics, preserving the fight', () => {
	const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
	const ordinary = resolveFight();
	const privateFight = resolveFight(true);

	expect(ordinary.outcome).toBe(FightOutcome.Timeout);
	expect(privateFight).toEqual(ordinary);
	for (const [calls, message] of [
		[warnings.mock.calls, 'Fight overtime started'],
		[errors.mock.calls, 'Fight reached maximum turn count']
	] as const) {
		const diagnostics = calls.filter(([label]) => label === message);
		expect(diagnostics).toHaveLength(2);
		const ordinaryDiagnostic = diagnostics[0]?.[1] as Record<string, unknown>;
		const { seed: loggedSeed, ...remainingFields } = ordinaryDiagnostic;
		expect(loggedSeed).toBe(seed);
		expect(diagnostics[1]?.[1]).toEqual(remainingFields);
	}
});

it('preserves invalid HP diagnostics while omitting the private seed', () => {
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	const message = 'Invalid fighter HP state: ';
	const failure = (privateFightSeed?: true) => {
		try {
			resolveFight(privateFightSeed, 999.5);
		} catch (error) {
			if (!(error instanceof Error) || !error.message.startsWith(message)) throw error;
			return JSON.parse(error.message.slice(message.length)) as Record<string, unknown>;
		}
		throw new Error('Expected invalid synthetic starting HP to fail');
	};

	const { seed: loggedSeed, ...remainingFields } = failure();
	expect(loggedSeed).toBe(seed);
	expect(remainingFields).toMatchObject({ startingHp: '999.5' });
	expect(failure(true)).toEqual(remainingFields);
});
