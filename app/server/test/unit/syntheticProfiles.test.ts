import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it } from 'vitest';

import { calculateFightVsMonsters } from '../../src/utils/fight/calculateFightVsMonsters.js';
import {
	buildCombatTeam,
	generateSyntheticProfiles,
	SYNTHETIC_PROFILE_VERSION,
	validateSyntheticProfile
} from '../../tools/sim/syntheticProfiles.js';

const fightSeed = 's1-coverage-001';
const place = PlaceEnum.PORT_MONSTRUEUX;
const user = { id: 'synthetic-s1', cooker: false };
const cloneMonster = (monster: Monster) => ({
	...monsterList[monster],
	elements: { ...monsterList[monster].elements },
	skills: monsterList[monster].skills ? [...monsterList[monster].skills] : undefined,
	zones: [...monsterList[monster].zones]
});

const profileSet = () => new Map(generateSyntheticProfiles().map(profile => [profile.id, profile]));

describe('synthetic Monster Island profiles', () => {
	it('generates nine valid profiles with reproducible fingerprints', () => {
		const first = generateSyntheticProfiles();
		const second = generateSyntheticProfiles();
		expect(first.map(profile => profile.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'X1', 'X2', 'X3']);
		expect(first.map(profile => profile.fingerprint)).toEqual(second.map(profile => profile.fingerprint));
		for (const profile of first) {
			expect(profile.version).toBe(SYNTHETIC_PROFILE_VERSION);
			expect(validateSyntheticProfile(profile)).toEqual([]);
		}
	});

	it('keeps P1 reproducible across an intervening profile generation', () => {
		const firstP1 = generateSyntheticProfiles().find(profile => profile.id === 'P1')!;
		const interveningP2 = generateSyntheticProfiles().find(profile => profile.id === 'P2')!;
		const secondP1 = generateSyntheticProfiles().find(profile => profile.id === 'P1')!;
		expect(interveningP2.id).toBe('P2');
		expect(secondP1.fingerprint).toBe(firstP1.fingerprint);
	});

	it('records a valid, sequential level-up history and legal skill choices', () => {
		for (const profile of generateSyntheticProfiles()) {
			for (const member of profile.members) {
				expect(member.startingLevel).toBe(1);
				expect(member.levelUps).toHaveLength(member.level - 1);
				expect(member.levelUps.map(step => step.levelBefore)).toEqual(
					Array.from({ length: member.level - 1 }, (_, index) => index + 1)
				);
				expect(member.levelUps.every(step => step.learnedSkillIds.length <= 1)).toBe(true);
				expect(member.skillIds.every(skillId => skillList[skillId] && skillList[skillId].type !== 'U')).toBe(true);
			}
		}
	});

	it('uses the intended archetypes without external advantages', () => {
		const profiles = profileSet();
		const p1 = profiles.get('P1')!.members[0];
		const p2 = profiles.get('P2')!.members[0];
		const p3 = profiles.get('P3')!.members[0];
		const p4 = profiles.get('P4')!.members[0];
		expect(p1.skillIds).not.toContain(Skill.SAUT);
		expect(p1.skillIds).not.toContain(Skill.MAITRE_LEVITATEUR);
		expect(p1.skillIds).not.toContain(Skill.ENVOL);
		expect(p1.skillIds).not.toContain(Skill.TORNADE);
		expect(p2.skillIds).toContain(Skill.AGILITE);
		expect(p2.skillIds).toContain(Skill.SAUT);
		expect(p3.skillIds).toContain(Skill.CHARGE_CORNUE);
		expect(p4.skillIds).toContain(Skill.CUIRASSE);
		for (const profile of profiles.values()) {
			for (const member of profile.members) {
				expect(member.currentLife).toBeGreaterThan(0);
				expect(member.currentLife).toBeLessThanOrEqual(member.maxLife);
			}
		}
	});

	it('builds independent group members and half-life X3 copies', () => {
		const profiles = profileSet();
		const p5 = profiles.get('P5')!;
		const p6 = profiles.get('P6')!;
		const x3 = profiles.get('X3')!;
		expect(p5.members.map(member => member.raceId)).toEqual([
			profiles.get('P1')!.members[0].raceId,
			profiles.get('P4')!.members[0].raceId
		]);
		expect(p6.members.map(member => member.raceId)).toEqual([
			profiles.get('P1')!.members[0].raceId,
			profiles.get('P2')!.members[0].raceId,
			profiles.get('P4')!.members[0].raceId
		]);
		expect(new Set(p6.members.map(member => member.logicalId)).size).toBe(3);
		expect(x3.members.map(member => member.currentLife)).toEqual(
			p6.members.map(member => Math.floor(member.maxLife / 2))
		);
		expect(x3.members.map(member => member.maxLife)).toEqual(p6.members.map(member => member.maxLife));
		const firstTeam = buildCombatTeam(p6);
		const secondTeam = buildCombatTeam(p6);
		expect(new Set(firstTeam.map(member => member.id)).size).toBe(firstTeam.length);
		expect(firstTeam.map(member => member.id)).toEqual(secondTeam.map(member => member.id));
		expect(firstTeam).not.toBe(secondTeam);
		expect(firstTeam[0].skills).not.toBe(secondTeam[0].skills);
		expect(p6.members[0].elements).not.toBe(profiles.get('P1')!.members[0].elements);
		expect(p6.members[0].levelUps).not.toBe(profiles.get('P1')!.members[0].levelUps);
		expect(p6.members[0].levelUps[0].statsAfter.elements).not.toBe(
			profiles.get('P1')!.members[0].levelUps[0].statsAfter.elements
		);
		firstTeam[0].skills.push({ skillId: Skill.CATCH });
		expect(secondTeam[0].skills.some(skill => skill.skillId === Skill.CATCH)).toBe(false);
		expect(p6.members[0].skillIds).not.toContain(Skill.CATCH);
	});

	it('does not equip items, statuses, catches, or account cooker bonuses', () => {
		const profile = profileSet().get('P6')!;
		const team = buildCombatTeam(profile);
		for (const member of team) {
			expect(member.items).toEqual([]);
			expect(member.status).toEqual([]);
			expect(member.catches).toEqual([]);
		}
		expect(user.cooker).toBe(false);
	});

	it('provides fresh inputs accepted by the shared fight calculator', () => {
		const result = calculateFightVsMonsters(
			buildCombatTeam(profileSet().get('P1')!),
			user,
			place,
			[cloneMonster(Monster.GOUPIGNON)],
			's1-profile-smoke-001'
		);
		expect(result.steps.length).toBeGreaterThan(0);
		expect(result.fighters.length).toBeGreaterThan(0);
	});

	it('records S1 profile generation and fight seeds separately', () => {
		const profile = profileSet().get('P2')!;
		expect(profile.members[0].progressionSeed).toMatch(/^hispano-s1-p2-/);
		expect(fightSeed).not.toBe(profile.members[0].progressionSeed);
	});
});

describe('effective synthetic fight coverage', () => {
	it('records a newly arrived Mouktiz Minimouk reinforcement', () => {
		const result = calculateFightVsMonsters(
			buildCombatTeam(profileSet().get('P6')!),
			user,
			place,
			[cloneMonster(Monster.MOUKTIZ)],
			fightSeed
		);
		const mouktiz = result.fighters.find(fighter => fighter.name === monsterList[Monster.MOUKTIZ].name);
		const summoned = result.fighters.find(fighter => fighter.name === monsterList[Monster.MINIMOUK_2].name);
		expect(mouktiz).toBeDefined();
		expect(summoned).toBeDefined();
		expect(mouktiz!.attacker).toBe(false);
		expect(summoned!.attacker).toBe(mouktiz!.attacker);
		expect(summoned!.type).toBe(FighterType.REINFORCEMENT);
		expect(result.steps).toContainEqual({ action: 'arrive', fid: summoned!.id });
		expect(result.steps).toContainEqual(
			expect.objectContaining({ action: 'skillAnnounce', skill: Skill.M_MOUKTIZ_SUMMON })
		);
		expect(new Set(result.fighters.map(fighter => fighter.id)).size).toBe(result.fighters.length);
	});

	it('measures actual Mantooze healing and an ally healed after death', () => {
		const result = calculateFightVsMonsters(
			buildCombatTeam(profileSet().get('P6')!),
			user,
			place,
			[cloneMonster(Monster.MANTOOZE), cloneMonster(Monster.MANTOOZE)],
			fightSeed
		);
		const announcedHeal = result.steps.some(
			step => step.action === 'skillAnnounce' && step.skill === Skill.M_HEAL_GROUP
		);
		const positiveHeals = result.steps.filter(step => step.action === 'heal' && step.hp > 0);
		const deadIds = new Set<number>();
		let revivedId: number | undefined;
		for (const step of result.steps) {
			if (step.action === 'death') deadIds.add(step.fighter.id);
			if (step.action === 'heal' && step.hp > 0 && deadIds.has(step.fighter.id)) {
				revivedId = step.fighter.id;
				break;
			}
		}
		expect(announcedHeal).toBe(true);
		expect(positiveHeals.length).toBeGreaterThan(0);
		expect(revivedId).toBeDefined();
		expect(result.fighters.some(fighter => fighter.id === revivedId && fighter.type === FighterType.MONSTER)).toBe(
			true
		);
	});

	it('uses P2 SAUT to hit a target while it is flying', () => {
		const p2 = profileSet().get('P2')!;
		const team = buildCombatTeam(p2);
		expect(team[0].skills.some(skill => skill.skillId === Skill.SAUT)).toBe(true);
		const result = calculateFightVsMonsters(
			team,
			user,
			place,
			[cloneMonster(Monster.FRUKOPTER), cloneMonster(Monster.WOLF), cloneMonster(Monster.PIRA)],
			fightSeed
		);
		const flying = new Set<number>();
		let hitFlyingTarget = false;
		for (const step of result.steps) {
			if (step.action === 'addStatus' && step.status === FightStatus.FLYING) flying.add(step.fighter.id);
			if (step.action === 'removeStatus' && step.status === FightStatus.FLYING) flying.delete(step.fighter.id);
			if (
				step.action === 'hit' &&
				step.fighter.id === team[0].id &&
				step.damage !== null &&
				step.damage > 0 &&
				flying.has(step.target.id)
			) {
				hitFlyingTarget = true;
			}
		}
		expect(result.steps.some(step => step.action === 'skillAnnounce' && step.skill === Skill.M_FRUKOPTER_FLIGHT)).toBe(
			true
		);
		expect(hitFlyingTarget).toBe(true);
	});
});
