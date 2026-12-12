import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { calculateFightBetweenPlayers, calculateFightVsMonsters } from '../../src/Fight/Service/fight.service.js';
import { type DinozToGetFighter, MONSTER_FIGHT_RULES } from '../../src/utils/fight/fight.mapper.js';
import {
	activateSkill,
	captureSuccessPercentage,
	checkDeaths,
	heal,
	randomlyGetSkill
} from '../../src/utils/fight/fightMethods.js';
import generateFight, { type DetailedFight } from '../../src/utils/fight/generateFight.js';
import getFighters, { initializeMonster } from '../../src/utils/fight/getFighters.js';
import { createXorShift32, hashStringToInt, type SeededRandom } from '../../src/utils/prng.js';

const flags = vi.hoisted(() => ({ island: true }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return flags.island ? ['monisl'] : [];
				}
			}
		}
	};
});
beforeEach(() => {
	flags.island = true;
});

const place = PlaceEnum.CONFINS_DES_STEPPES;
const user = { id: 'catch-fixture', cooker: false };
const enemy = monsterList[Monster.GOUPIGNON];
const boss = bossList[Boss.DEMYOM_DEFENDER];
const rng = (seed = 'capture-fixture-alpha') => createXorShift32(hashStringToInt(seed));
const dinoz = (count: number, glove = true, id = 101): DinozToGetFighter => ({
	id,
	userId: user.id,
	name: 'Fixture ' + id,
	level: 10,
	life: 100,
	maxLife: 100,
	nbrUpFire: 4,
	nbrUpWood: 3,
	nbrUpWater: 3,
	nbrUpLightning: 3,
	nbrUpAir: 3,
	display: 'st00000000000000',
	items: [],
	skills: [],
	status: glove ? [{ statusId: DinozStatusId.CATCHING_GLOVE }] : [],
	catches: Array.from({ length: count }, (_, i) => ({
		id: id * 10 + i,
		hp: 13 + i,
		monsterId: i % 2 ? Monster.MINIMOUK : Monster.MINIMOUK_2
	}))
});

function setup(owner: DinozToGetFighter, options: { seed?: string; boss?: boolean; capture?: boolean } = {}) {
	const random = rng(options.seed);
	const rules = { ...MONSTER_FIGHT_RULES, canUseCapture: flags.island && (options.capture ?? true) };
	const fighters = getFighters(
		{ dinozList: [owner], monsterList: [] },
		{ dinozList: [], monsterList: options.boss ? [enemy, boss] : [enemy] },
		place,
		random,
		rules.canUseCapture
	);
	return { fighters, rules, random, owner: fighters.find(f => f.id === owner.id)! };
}

function fight(fighters: DetailedFight['fighters'], random: SeededRandom, canUseCapture = true): DetailedFight {
	return {
		fighters,
		rng: random,
		place,
		outcome: null,
		steps: [],
		overtimeDamage: 0,
		initialDinozList: [],
		protectedFighters: [],
		deads: [],
		time: 0,
		nextStatusTrigger: 0,
		nextCycleTrigger: 0,
		lastFighterId: undefined,
		attackerData: { hasCook: false },
		defenderData: { hasCook: false },
		rules: { ...MONSTER_FIGHT_RULES, canUseCapture },
		stats: {} as DetailedFight['stats'],
		cursedWandTargets: []
	};
}

const companions = (fighters: DetailedFight['fighters']) => fighters.filter(member => member.catchId !== undefined);
const ownedCatch = (fighter: DetailedFight['fighters'][number]) =>
	fighter.skills.find(skill => skill.id === Skill.CATCH);

describe('capture and stored companions', () => {
	it.each([
		[1, 100, 7],
		[5, 50, 40],
		[10, 10, 70],
		[35, 100, 75]
	])('uses the N70 formula with level difference %i and health %i%%', (delta, hp, expected) => {
		expect(captureSuccessPercentage(5 + delta, { level: 5, hp, maxHp: 100 })).toBe(expected);
	});

	it('counts only living stored catches and preserves dead legacy rows', () => {
		const input = dinoz(5);
		input.catches.slice(1).forEach(caught => {
			caught.hp = 0;
		});
		const { fighters, owner } = setup(input);
		expect(ownedCatch(owner)?.probability).toBe(3);
		expect(companions(fighters).map(fighter => fighter.catchId)).toEqual([input.catches[0].id]);
		expect(input.catches).toHaveLength(5);
	});

	it('filters dead, equal-level, and unauthorized enemies before choosing a target, without doing damage', () => {
		const input = dinoz(0);
		const random = rng();
		const roster = [enemy, enemy, enemy, monsterList[Monster.MINIMOUK_2]];
		const fighters = getFighters(
			{ dinozList: [input], monsterList: [] },
			{ dinozList: [], monsterList: roster },
			place,
			random,
			true
		);
		const owner = fighters.find(f => f.id === input.id)!;
		const targets = fighters.filter(f => !f.attacker);
		targets[0].hp = 0;
		targets[1].level = owner.level;
		targets[2].hp = 20;
		const data = fight(fighters, () => 0);
		expect(activateSkill(data, ownedCatch(owner)!)).toBe(true);
		expect(targets.map(f => f.catcher)).toEqual([undefined, undefined, input.id, undefined]);
		expect(targets[2].hp).toBe(20);
		expect(data.steps.find(step => step.action === 'hypnotize')).toMatchObject({
			fighter: { id: owner.id, attacker: true },
			target: { id: targets[2].id, attacker: true }
		});
	});

	it('separates initial PV, natural maximum and the new capture healing cap, including permanent death', () => {
		const { fighters, owner } = setup(dinoz(0));
		const target = fighters.find(f => !f.attacker)!;
		const data = fight(fighters, () => 0);
		target.hp = 15;
		expect(activateSkill(data, ownedCatch(owner)!)).toBe(true);
		expect(target.captureHealingLimit).toBe(15);
		expect(target.maxHp).toBeGreaterThan(15);
		target.hp = 3;
		heal(data, target, 80);
		expect(target.hp).toBe(15);
		target.hp = 0;
		checkDeaths(data);
		heal(data, target, 80);
		expect(target.hp).toBe(0);
	});
	it.each([
		[0, 5],
		[1, 3],
		[2, 1],
		[3, 0],
		[5, 0],
		[7, 0]
	])(
		'uses all %i stored rows for the fixed probability %i and selects up to three companions',
		(count, probability) => {
			const input = dinoz(count);
			const before = structuredClone(input);
			const { fighters, owner } = setup(input);
			const active = companions(fighters);
			expect(active).toHaveLength(Math.min(3, count));
			expect(new Set(active.map(member => member.catchId)).size).toBe(active.length);
			expect(new Set(fighters.map(member => member.id)).size).toBe(fighters.length);
			for (const member of active) {
				const row = input.catches.find(entry => entry.id === member.catchId);
				expect(row).toBeDefined();
				expect(member).toMatchObject({
					catcher: input.id,
					type: FighterType.REINFORCEMENT,
					attacker: true,
					hp: row!.hp,
					startingHp: row!.hp
				});
			}
			expect(ownedCatch(owner)).toMatchObject({ probability, priority: 1, energy: 10 });
			expect(skillList[Skill.CATCH].probability).toBe(5);
			if (probability > 0) {
				expect(
					randomlyGetSkill(
						fight(fighters, () => (probability - 0.5) / 100),
						owner
					)?.id
				).toBe(Skill.CATCH);
				expect(
					randomlyGetSkill(
						fight(fighters, () => probability / 100),
						owner
					)
				).toBeNull();
			} else {
				expect(
					randomlyGetSkill(
						fight(fighters, () => 0),
						owner
					)
				).toBeNull();
			}
			expect(input).toEqual(before);
		}
	);

	it('selects reproducibly without replacement, independently of database row order', () => {
		const input = dinoz(7);
		const selection = (owner: DinozToGetFighter, seed?: string) =>
			companions(setup(owner, { seed }).fighters).map(member => member.catchId);
		const expected = selection(input);
		expect(selection({ ...input, catches: [...input.catches].reverse() })).toEqual(expected);
		expect(selection(input, 'capture-fixture-beta')).not.toEqual(expected);
		expect(input.catches).toHaveLength(7);
	});

	it('allows stored companions without a glove or learned CATCH', () => {
		const { fighters, owner } = setup(dinoz(5, false));
		expect(ownedCatch(owner)).toBeUndefined();
		expect(companions(fighters)).toHaveLength(3);
	});

	it('wires the gameplay switch through to ordinary combat without changing the stored roster', () => {
		const input = dinoz(5, false);
		const run = () => calculateFightVsMonsters([input], user, place, [enemy], 'capture-gameplay', [], { timeout: 1 });
		const enabled = run();
		expect(enabled.catches).toHaveLength(3);
		expect(enabled.catches.every(caught => input.catches.some(row => row.id === caught.id))).toBe(true);
		flags.island = false;
		expect(run().catches).toEqual([]);
		expect(input.catches).toHaveLength(5);
	});

	it('allows the companions against a real boss but refuses CATCH even with a regular target', () => {
		const { fighters, owner } = setup(dinoz(2), { boss: true });
		expect(companions(fighters)).toHaveLength(2);
		const roll = vi.fn(() => 0);
		const data = fight([owner, ...fighters.filter(member => member !== owner)], roll);
		const energy = owner.energy;
		expect(randomlyGetSkill(data, owner)).toBeNull();
		expect(activateSkill(data, ownedCatch(owner)!)).toBe(false);
		expect(roll).not.toHaveBeenCalled();
		expect(data.steps).toEqual([]);
		expect(owner.energy).toBe(energy);
	});

	it('blocks CATCH permanently after a late boss appears, including if it leaves the roster', () => {
		const { fighters, owner } = setup(dinoz(1));
		const data = fight([owner, ...fighters.filter(member => member !== owner)], () => 0);
		const skill = ownedCatch(owner)!;
		expect(randomlyGetSkill(data, owner)?.id).toBe(Skill.CATCH);
		const lateBoss = initializeMonster(
			{ existingMonsters: 100, renfortApplied: 0, wormCalls: 0 },
			null,
			1,
			boss,
			place,
			false,
			rng()
		);
		data.fighters.push(lateBoss);
		expect(activateSkill(data, skill)).toBe(false);
		lateBoss.hp = 0;
		lateBoss.escaped = true;
		expect(randomlyGetSkill(data, owner)).toBeNull();
		data.fighters.pop();
		expect(randomlyGetSkill(data, owner)).toBeNull();
		expect(activateSkill(data, skill)).toBe(false);
		expect(data.steps).toEqual([]);
		expect(companions(data.fighters)).toHaveLength(1);
	});

	it.each([Monster.GOUPIGNON, Monster.GOUPIGNON2, Monster.GOUPIGNON3])(
		'keeps the exact species %s when a fighter with a shared display name is captured',
		monsterId => {
			const input = dinoz(0);
			const random = rng('capture-success');
			const fighters = getFighters(
				{ dinozList: [input], monsterList: [] },
				{ dinozList: [], monsterList: [monsterList[monsterId]] },
				place,
				random,
				true
			);
			const owner = fighters.find(member => member.id === input.id)!;
			const target = fighters.find(member => member.type === FighterType.MONSTER)!;
			expect(target.name).toBe('goupignon');
			const data = fight([owner, target], random);
			expect(activateSkill(data, ownedCatch(owner)!)).toBe(true);
			expect(target.catcher).toBe(input.id);
			const result = generateFight(
				{
					seed: 'capture-success',
					rules: MONSTER_FIGHT_RULES,
					fighters: data.fighters,
					initialDinozList: [input],
					attackerHasCook: false,
					defenderHasCook: false,
					place,
					timeout: 1
				},
				place,
				random
			);
			expect(result.catches).toEqual([{ dinozId: input.id, monsterId, hp: target.hp, id: undefined }]);
		}
	);

	it('keeps the original activation chance after a successful in-fight capture', () => {
		const { fighters, owner } = setup(dinoz(1));
		const data = fight([owner, ...fighters.filter(member => member !== owner)], rng('capture-success'));
		const skill = ownedCatch(owner)!;
		expect(activateSkill(data, skill)).toBe(true);
		expect(data.fighters.some(member => member.catcher === owner.id && member.catchId === undefined)).toBe(true);
		expect(skill.probability).toBe(3);
	});

	it.each(['rules', 'feature'] as const)('disables companions and new captures via the %s gate', via => {
		const input = dinoz(5);
		const before = structuredClone(input);
		flags.island = via !== 'feature';
		const { fighters, owner, rules, random } = setup(input, { capture: via !== 'rules' });
		expect(companions(fighters)).toHaveLength(0);
		expect(ownedCatch(owner)).toBeUndefined();
		const data = fight([owner, ...fighters.filter(member => member !== owner)], () => 0, rules.canUseCapture);
		expect(activateSkill(data, skillList[Skill.CATCH])).toBe(false);
		expect(data.steps).toEqual([]);
		const result = generateFight(
			{
				seed: 'capture-disabled',
				rules,
				fighters,
				initialDinozList: [input],
				attackerHasCook: false,
				defenderHasCook: false,
				place,
				timeout: 12
			},
			place,
			random
		);
		expect(result.catches).toEqual([]);
		expect(result.steps.some(step => step.action === 'skillAnnounce' && step.skill === Skill.CATCH)).toBe(false);
		expect(input).toEqual(before);
		if (via === 'feature')
			expect(calculateFightVsMonsters([input], user, place, [enemy], 'disabled-public').catches).toEqual([]);
	});

	it('never adds companions or captures in PvP, even with permissive monster rules', () => {
		const a = dinoz(5);
		a.skills.push({ skillId: Skill.CATCH });
		const b = dinoz(7, true, 202);
		const before = structuredClone([a, b]);
		const result = calculateFightBetweenPlayers(MONSTER_FIGHT_RULES, [a], false, [b], false, place, 20, 'capture-pvp');
		expect(result.fighters).toHaveLength(2);
		expect(result.catches).toEqual([]);
		expect(result.steps.some(step => step.action === 'skillAnnounce' && step.skill === Skill.CATCH)).toBe(false);
		expect([a, b]).toEqual(before);
	});

	it('withdraws only the dead owner’s companions and reports their stored identity and HP', () => {
		const input = dinoz(1, false);
		const other = dinoz(1, false, 202);
		const random = rng('capture-withdrawal');
		const fighters = getFighters(
			{ dinozList: [input, other], monsterList: [] },
			{ dinozList: [], monsterList: [enemy] },
			place,
			random,
			true
		);
		const owned = companions(fighters).find(member => member.catcher === input.id)!;
		const allied = companions(fighters).find(member => member.catcher === other.id)!;
		const owner = fighters.find(member => member.id === input.id)!;
		owner.hp = 0;
		const data = fight(fighters, random);
		checkDeaths(data);
		expect(owned.escaped).toBe(true);
		expect(allied.escaped).toBeFalsy();
		expect(data.steps).toContainEqual(
			expect.objectContaining({ action: 'leave', fighter: expect.objectContaining({ id: owned.id }) })
		);
		expect(owned).toMatchObject({ catchId: input.catches[0].id, hp: input.catches[0].hp });
		const result = generateFight(
			{
				seed: 'capture-withdrawal',
				rules: MONSTER_FIGHT_RULES,
				fighters,
				initialDinozList: [input, other],
				attackerHasCook: false,
				defenderHasCook: false,
				place,
				timeout: 1
			},
			place,
			random
		);
		expect(result.catches).toContainEqual({
			id: input.catches[0].id,
			dinozId: input.id,
			monsterId: Monster.MINIMOUK_2,
			hp: input.catches[0].hp
		});
	});
});
