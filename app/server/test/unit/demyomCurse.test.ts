import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { getSpecialStat, SpecialStat } from '@dinorpg/core/models/skills/getSpecialStats.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it } from 'vitest';

import { type DinozToGetFighter, MONSTER_FIGHT_RULES } from '../../src/utils/fight/fight.mapper.js';
import { activateSkill, checkDeaths, createStatus } from '../../src/utils/fight/fightMethods.js';
import generateFight, { type DetailedFight } from '../../src/utils/fight/generateFight.js';
import { getFighterArmor, initializeDinoz, initializeMonster } from '../../src/utils/fight/getFighters.js';

const place = PlaceEnum.RUINES_DE_CUSCOUZ;
const curse = DinozStatusId.CUSCOUZ_MALEDICTION;
const rng = () => 0.5;
const memory = () => ({ existingMonsters: 0, renfortApplied: 0, wormCalls: 0 });

function fighter(id: number, teamIndex = 0, statusIds: DinozStatusId[] = []) {
	const dinoz: DinozToGetFighter = {
		id,
		userId: 'demyom-test',
		display: 'st00000000000000',
		name: 'Fixture ' + id,
		level: 30,
		life: 100,
		maxLife: 100,
		nbrUpFire: 10,
		nbrUpWood: 10,
		nbrUpWater: 10,
		nbrUpLightning: 10,
		nbrUpAir: 10,
		items: [],
		skills: [],
		status: statusIds.map(statusId => ({ statusId })),
		catches: []
	};
	return initializeDinoz(null, teamIndex, dinoz, place, false, rng);
}

function battle(fighters: DetailedFight['fighters']): DetailedFight {
	return {
		rng,
		place,
		outcome: null,
		steps: [],
		overtimeDamage: 0,
		initialDinozList: [],
		fighters,
		protectedFighters: [],
		deads: [],
		time: 0,
		nextStatusTrigger: 0,
		nextCycleTrigger: 0,
		lastFighterId: undefined,
		attackerData: { hasCook: false },
		defenderData: { hasCook: false },
		rules: { ...MONSTER_FIGHT_RULES },
		stats: {} as DetailedFight['stats'],
		cursedWandTargets: []
	};
}

const demyom = () => initializeMonster(memory(), null, 1, bossList[Boss.DEMYOM_DEFENDER], place, false, rng);

function resolve(fighters: DetailedFight['fighters'], timeout?: number) {
	// These fixtures start with casualties already in the roster.
	for (const fighter of fighters) fighter.time = 0;
	return generateFight(
		{
			seed: 'demyom-test',
			place,
			fighters,
			initialDinozList: [],
			rules: MONSTER_FIGHT_RULES,
			attackerHasCook: false,
			defenderHasCook: false,
			timeout
		},
		place,
		rng
	);
}

describe('N34 Demyom', () => {
	it('marks live, dead, escaped and ethereal participants once after victory', () => {
		const boss = demyom();
		boss.hp = 0;
		const live = fighter(1);
		const dead = fighter(2);
		dead.hp = 0;
		const escaped = fighter(3);
		escaped.escaped = true;
		const ethereal = fighter(4);
		ethereal.status.push(createStatus(FightStatus.INTANGIBLE), createStatus(FightStatus.NO_CURSE));
		const sameSide = fighter(5, 1);
		sameSide.hp = 0;
		const alreadyCursed = fighter(6, 0, [curse]);
		const companion = initializeMonster(memory(), null, 0, monsterList[Monster.MINIMOUK], place, true, rng);
		companion.id = -2;
		const fight = resolve([live, dead, escaped, ethereal, sameSide, alreadyCursed, boss, companion]);
		expect(fight.outcome).toBe(FightOutcome.AttackerWin);

		for (const affected of [live, dead, escaped, ethereal]) {
			expect(affected.permanentStatusGained).toEqual([curse]);
		}
		for (const unaffected of [sameSide, alreadyCursed, companion]) {
			expect(unaffected.permanentStatusGained).toEqual([]);
		}
		expect(alreadyCursed.hasCuscozMalediction).toBe(true);
		expect(fight.steps.flatMap(step => (step.action === 'cursed' ? [step.fighter.id] : [])).sort()).toEqual([
			live.id,
			ethereal.id
		]);
	});

	it('requires the specific boss identity even if another monster has its attack skill', () => {
		const ordinary = initializeMonster(
			memory(),
			null,
			1,
			{ ...monsterList[Monster.DEMYOM], skills: [Skill.M_DEMYOM_ATTACK] },
			place,
			false,
			rng
		);
		const opponent = fighter(1);
		ordinary.hp = 0;
		expect(resolve([ordinary, opponent]).outcome).toBe(FightOutcome.AttackerWin);
		expect(opponent.permanentStatusGained).toEqual([]);
	});

	it('allows normal death with no eligible target and keeps the ordinary heal', () => {
		const boss = demyom();
		const opponent = fighter(1, 1);
		const fight = battle([boss, opponent]);
		boss.hp = 125;
		expect(activateSkill(fight, skillList[Skill.M_DEMYOM_HEAL])).toBe(true);
		expect(boss.hp).toBe(175);
		boss.hp = 0;
		checkDeaths(fight);
		expect(boss.hp).toBe(0);
		expect(fight.deads).toContain(boss.id);
		expect(opponent.permanentStatusGained).toEqual([]);
	});

	it.each([false, true])('keeps the curse unchanged after a tie with an existing curse of %s', alreadyCursed => {
		const boss = demyom();
		const opponent = fighter(1, 0, alreadyCursed ? [curse] : []);
		boss.hp = 0;
		opponent.hp = 0;
		const fight = resolve([boss, opponent]);
		expect(fight.outcome).toBe(FightOutcome.Tie);
		expect(opponent.permanentStatusGained).toEqual([]);
		expect(Boolean(opponent.hasCuscozMalediction)).toBe(alreadyCursed);
		expect(fight.steps.some(step => step.action === 'cursed')).toBe(false);
	});

	it.each([FightOutcome.DefenderWin, FightOutcome.Timeout])(
		'adds no curse for a boss death followed by outcome %s',
		outcome => {
			const boss = demyom();
			boss.hp = 0;
			const otherDefender = initializeMonster(memory(), null, 1, monsterList[Monster.MINIMOUK], place, false, rng);
			otherDefender.id = -2;
			otherDefender.skills = [];
			otherDefender.status.push(createStatus(FightStatus.NO_ASSAULT));
			const opponent = fighter(1);
			if (outcome === FightOutcome.DefenderWin) opponent.hp = 0;
			const fight = resolve([opponent, boss, otherDefender], 0.1);
			expect(fight.outcome).toBe(outcome);
			expect(fight.steps).toContainEqual(
				expect.objectContaining({ action: 'death', fighter: expect.objectContaining({ id: boss.id }) })
			);
			expect(opponent.permanentStatusGained).toEqual([]);
			expect(fight.steps.some(step => step.action === 'cursed')).toBe(false);
		}
	);
});

describe('N63-R1 effective armor', () => {
	it.each([
		[0.8, 0, 0],
		[1, 0, 0],
		[1.5, 0.5, 0.35],
		[1.9, 0.9, 0.63],
		[2.5, 0.9, 0.63]
	])('evaluates raw armor %s after the ordinary cap', (raw, normal, cursed) => {
		const leader = fighter(1, 0, [curse, curse]);
		leader.stats.special.armor = raw;
		expect(getFighterArmor(leader)).toBeCloseTo(cursed);
		const cured = fighter(1);
		cured.stats.special.armor = raw;
		expect(getFighterArmor(cured)).toBeCloseTo(normal);
	});

	it('gives the fiche the same relative reduction after normal skill bonuses', () => {
		const input = { items: [], nbrUpFire: 0, nbrUpWood: 0, nbrUpLightning: 0, nbrUpAir: 0, nbrUpWater: 0 };
		const armorSkill = Object.values(skillList).find(skill => skill.effects?.armor);
		expect(armorSkill).toBeDefined();
		const skills = [armorSkill!];
		const normal = getSpecialStat(input, [], skills, SpecialStat.ARMOR)!;
		const cursed = getSpecialStat(input, [curse, curse], skills, SpecialStat.ARMOR)!;
		expect(cursed.value - 1).toBeCloseTo(Math.min(0.9, Math.max(0, normal.value - 1)) * 0.7);
	});
});
