import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { expect, it } from 'vitest';

import { type DinozToGetFighter, MONSTER_FIGHT_RULES } from '../../src/utils/fight/fight.mapper.js';
import { activateSkill, checkDeaths, hasStatus } from '../../src/utils/fight/fightMethods.js';
import type { DetailedFight } from '../../src/utils/fight/generateFight.js';
import { initializeDinoz, initializeMonster } from '../../src/utils/fight/getFighters.js';

const place = PlaceEnum.PALAIS_DU_GROTOX;
const rng = () => 0.5;
const memory = { existingMonsters: 0, renfortApplied: 0, wormCalls: 0 };

function dinoz(id: number, team: number, items: Item[] = [], cursed = false) {
	const data: DinozToGetFighter = {
		id,
		userId: 'test',
		display: 'st00000000000000',
		name: 'Dinoz ' + id,
		level: 30,
		life: 100,
		maxLife: 100,
		nbrUpFire: 50,
		nbrUpWood: 10,
		nbrUpWater: 10,
		nbrUpLightning: 50,
		nbrUpAir: 10,
		items: items.map(itemId => ({ itemId })),
		skills: [],
		status: cursed ? [{ statusId: DinozStatusId.CUSCOUZ_MALEDICTION }] : [],
		catches: []
	};
	return initializeDinoz(null, team, data, place, false, rng);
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

it('ends the palace encounter at the Grotox death callback even while his guard is alive', () => {
	const king = initializeMonster(memory, null, 1, bossList[Boss.GROTOX], place, false, rng);
	const guard = initializeMonster(memory, null, 1, monsterList[Monster.FRUTOX_DEFENDER], place, false, rng);
	guard.id = -8;
	const player = dinoz(1, 0);
	const fight = battle([player, king, guard]);
	fight.grotoxPalaceEncounter = true;
	checkDeaths(fight);
	expect(fight.outcome).toBeNull();
	king.hp = 0;
	checkDeaths(fight);
	expect(fight.grotoxDefeated).toBe(true);
	expect(fight.outcome).toBe(FightOutcome.AttackerWin);
	expect(king.hp).toBe(1);
	expect(player.escaped).toBe(true);
	expect(guard.hp).toBeGreaterThan(0);
	expect(fight.deads).not.toContain(king.id);
});

it('does not replace ordinary Grotox death outside the palace scene', () => {
	const king = initializeMonster(memory, null, 1, bossList[Boss.GROTOX], place, false, rng);
	king.hp = 0;
	const fight = battle([dinoz(1, 0), king]);
	checkDeaths(fight);
	expect(fight.grotoxDefeated).toBeUndefined();
	expect(fight.deads).toContain(king.id);
});

it('expels the Dinoz party when a story patrol guard would die, preserving the guard and prior deaths', () => {
	const patrol = initializeMonster(memory, null, 1, monsterList[Monster.VEGETOX_GUARD], place, false, rng);
	const ordinary = initializeMonster(memory, null, 1, monsterList[Monster.VEGETOX_GUARD], place, false, rng);
	const leader = dinoz(1, 0);
	const follower = dinoz(2, 0);
	follower.hp = 0;
	const fight = battle([leader, follower, ordinary, patrol]);
	fight.monislOutpostGuardIds = new Set([patrol.id]);
	ordinary.hp = 0;
	checkDeaths(fight);
	expect(fight.monislOutpostExpelled).toBeUndefined();
	expect(fight.deads).toContain(ordinary.id);
	patrol.hp = 0;
	checkDeaths(fight);
	expect(fight.monislOutpostExpelled).toBe(true);
	expect(fight.outcome).toBe(FightOutcome.DefenderWin);
	expect(patrol.hp).toBe(1);
	expect(leader.escaped).toBe(true);
	expect(fight.deads).toContain(follower.id);
	expect(fight.deads).not.toContain(patrol.id);
	expect(fight.steps).toContainEqual({ action: 'skillAnnounce', fid: patrol.id, skill: Skill.M_VEGETOX_DEFENDER });
});

it('keeps the ordinary outpost guard when no hostile patrol is injected', () => {
	const ordinary = initializeMonster(memory, null, 1, monsterList[Monster.VEGETOX_GUARD], place, false, rng);
	const player = dinoz(1, 0);
	const fight = battle([player, ordinary]);
	ordinary.hp = 0;
	checkDeaths(fight);
	expect(fight.monislOutpostExpelled).toBeUndefined();
	expect(fight.deads).toContain(ordinary.id);
	expect(fight.outcome).toBe(FightOutcome.AttackerWin);
	expect(player.escaped).toBeFalsy();
});

it('does not grant a new capture source when only the scripted patrol remains', () => {
	const patrol = initializeMonster(memory, null, 1, monsterList[Monster.VEGETOX_GUARD], place, false, rng);
	const player = dinoz(1, 0);
	const fight = battle([player, patrol]);
	const energy = player.energy;
	fight.rules.canUseCapture = true;
	fight.monislOutpostGuardIds = new Set([patrol.id]);
	expect(activateSkill(fight, { ...skillList[Skill.CATCH], probability: 5 })).toBe(false);
	expect(patrol.catcher).toBeUndefined();
	expect(player.energy).toBe(energy);
	expect(fight.steps).toEqual([]);
});

it.each([
	[25, false],
	[26, true]
] as const)('only consumes the detector for indirect loss greater than 25 (%s)', (hp, saved) => {
	const source = dinoz(2, 1, [Item.SCALE]);
	const target = dinoz(1, 0, [Item.DANGER_DETECTOR]);
	const fight = battle([target, source]);
	target.hp = hp;
	source.hp = 0;
	checkDeaths(fight);
	expect(target.hp).toBe(saved ? hp : 0);
	expect(target.itemsUsed).toEqual(saved ? [Item.DANGER_DETECTOR] : []);
});

it('breaks a costume on a direct fire hit and restores the cursed skin without consuming the detector', () => {
	const source = dinoz(2, 1);
	const target = dinoz(1, 0, [Item.DANGER_DETECTOR, Item.VEGETOX_COSTUME], true);
	target.costume = { skin: monsterList[Monster.VEGETOX_GUARD], breakable: true, item: Item.VEGETOX_COSTUME };
	const fight = battle([source, target]);
	activateSkill(fight, skillList[Skill.BOULE_DE_FEU]);
	expect(target.itemsUsed).toEqual([Item.VEGETOX_COSTUME]);
	expect(target.hasCuscozMalediction).toBe(true);
	expect(target.costume).toEqual({ skin: monsterList[Monster.FRUTOX_DEFENDER], breakable: false });
	expect(fight.steps).toContainEqual(expect.objectContaining({ action: 'loseCostume', fid: target.id }));
});

it('does not activate the detector under permanent-equipment-only rules', () => {
	const source = dinoz(2, 1, [Item.SCALE]);
	const target = dinoz(1, 0, [Item.DANGER_DETECTOR]);
	const fight = battle([target, source]);
	fight.rules.canUsePermanentEquipmentOnly = true;
	target.hp = 26;
	source.hp = 0;
	checkDeaths(fight);
	expect(target.hp).toBe(0);
	expect(target.itemsUsed).toEqual([]);
});

it('reflects a lightning attack at one opponent and gains short flames on a fire attack', () => {
	const source = dinoz(2, 0);
	const guard = initializeMonster(memory, null, 1, monsterList[Monster.VEGETOX_GUARD_2], place, false, rng);
	guard.hp = 1_000;
	guard.maxHp = 1_000;
	const energy = guard.energy;
	const fight = battle([source, guard]);
	activateSkill(fight, skillList[Skill.ECLAIR_SINUEUX]);
	expect(guard.hp).toBe(1_000);
	expect(guard.energy).toBe(energy);
	expect(fight.steps).toContainEqual(
		expect.objectContaining({
			action: 'skillActivate',
			fid: guard.id,
			skill: Skill.M_VEGETOX_DEFENDER,
			targets: [expect.objectContaining({ tid: source.id })]
		})
	);
	if (source.hp <= 0) source.hp = 100;
	activateSkill(fight, skillList[Skill.BOULE_DE_FEU]);
	expect(hasStatus(guard, FightStatus.TORCHED)).toBe(true);
});
