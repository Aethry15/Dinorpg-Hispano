/**
 * DinoRPG Hispano — restoration of the Cuzcous guardians' historical skills (Mantooze and Mouktiz).
 *
 * Historical reference (Motion Twin, CC BY-NC-SA 4.0):
 * - src/fight/SkillsImpl.hx: _mantoo (noPoison + addAttack(3, 15)), _mosqui (addEvent(10, 50) intangibility,
 *   addEvent(5, 30) m.addMonster(minim2)), _healg, _rminit.
 * - src/data/Skill.hx: DEFAULT_ENERGY_COST = 20.
 * - xml/fr/monsters.xml: mantoo (level 25, 50 HP, skills="mantoo:healg"), mosqui (level 20, 30 HP, skills="mosqui:rminit"),
 *   minim2 ("invoc du Mouktiz").
 *
 * Every random roll is scripted: no assertion depends on an unstable probabilistic outcome.
 */
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { SkillType } from '@dinorpg/core/models/enums/SkillType.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it } from 'vitest';

import { MONSTER_FIGHT_RULES } from '../../src/utils/fight/fight.mapper.js';
import {
	activateEvent,
	activateSkill,
	getOpponents,
	hasStatus,
	randomlyGetEvent,
	randomlyGetSkill
} from '../../src/utils/fight/fightMethods.js';
import generateFight, { type DetailedFight } from '../../src/utils/fight/generateFight.js';
import { initializeMonster } from '../../src/utils/fight/getFighters.js';
import { mulberry32, type SeededRandom } from '../../src/utils/prng.js';

type Memory = { existingMonsters: number; renfortApplied: number; wormCalls: number };

const newMemory = (): Memory => ({ existingMonsters: 0, renfortApplied: 0, wormCalls: 0 });

// Monster creation only uses the RNG for tie-breaks and start time; a constant keeps it deterministic.
const creationRng: SeededRandom = () => 0.5;

const createFighter = (memory: Memory, fiche: MonsterFiche, teamIndex: 0 | 1) =>
	initializeMonster(memory, null, teamIndex, fiche, PlaceEnum.ANYWHERE, false, creationRng);

const createReinforcement = (memory: Memory, fiche: MonsterFiche, teamIndex: 0 | 1) =>
	initializeMonster(memory, null, teamIndex, fiche, PlaceEnum.ANYWHERE, true, creationRng);

// Returns the given values in order and fails loudly if the engine asks for more than scripted.
const scriptedRng = (values: number[]): SeededRandom => {
	let index = 0;
	return () => {
		if (index >= values.length) {
			throw new Error(`Scripted RNG exhausted after ${values.length} value(s)`);
		}
		return values[index++];
	};
};

const createFight = (fighters: DetailedFight['fighters'], rng: SeededRandom): DetailedFight => ({
	rng,
	place: PlaceEnum.ANYWHERE,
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
});

// Events can be skills or items; only skills carry an id.
const eventSkillId = (event: ReturnType<typeof randomlyGetEvent>) => (event && 'id' in event ? event.id : undefined);

const allMonsterLikes = (): MonsterFiche[] => [...Object.values(monsterList), ...Object.values(bossList)];

describe('Cuzcous guardians — Mantooze (mantoo)', () => {
	it('keeps its historical identity and stats', () => {
		const mantooze = monsterList[Monster.MANTOOZE];
		expect(mantooze.name).toBe('mantoo');
		expect(mantooze.level).toBe(25);
		expect(mantooze.hp).toBe(50);
		expect(mantooze.bonus_attack).toBe(40);
		expect(mantooze.bonus_defense).toBe(10);
		expect(mantooze.skills).toEqual([Skill.M_LAST_BREATH, Skill.M_HEAL_GROUP]);
	});

	it('configures M_LAST_BREATH as in MT: 15% probability, priority 3, 20 energy', () => {
		const lastBreath = skillList[Skill.M_LAST_BREATH];
		expect(lastBreath.type).toBe(SkillType.A);
		expect(lastBreath.probability).toBe(15);
		expect(lastBreath.priority).toBe(3);
		expect(lastBreath.energy).toBe(20);
	});

	it('only Mantooze uses M_LAST_BREATH, so the change is isolated', () => {
		const users = allMonsterLikes().filter(m => m.skills?.includes(Skill.M_LAST_BREATH));
		expect(users.map(m => m.name)).toEqual(['mantoo']);
	});

	it('keeps M_HEAL_GROUP unchanged (priority 1, 100%, 20 energy, event)', () => {
		const healGroup = skillList[Skill.M_HEAL_GROUP];
		expect(healGroup.type).toBe(SkillType.E);
		expect(healGroup.priority).toBe(1);
		expect(healGroup.probability).toBe(100);
		expect(healGroup.energy).toBe(20);
	});

	it('selects M_LAST_BREATH on a roll below 15 and not on a roll of 15', () => {
		const memory = newMemory();
		const mantooze = createFighter(memory, monsterList[Monster.MANTOOZE], 1);

		expect(randomlyGetSkill(createFight([mantooze], scriptedRng([0.14])), mantooze)?.id).toBe(Skill.M_LAST_BREATH);
		expect(randomlyGetSkill(createFight([mantooze], scriptedRng([0.15])), mantooze)).toBeNull();
	});

	it('does not select M_LAST_BREATH without enough energy', () => {
		const memory = newMemory();
		const mantooze = createFighter(memory, monsterList[Monster.MANTOOZE], 1);
		mantooze.energy = 19;

		// No roll is consumed because the energy check happens first.
		expect(randomlyGetSkill(createFight([mantooze], scriptedRng([])), mantooze)).toBeNull();
	});

	it('is immune to poison (NO_POISON) through the existing monster bonus mechanism', () => {
		const mantooze = createFighter(newMemory(), monsterList[Monster.MANTOOZE], 1);
		expect(hasStatus(mantooze, FightStatus.NO_POISON)).toBe(true);
	});

	it('poisons non-immune opponents, spares immune ones and consumes 20 energy', () => {
		const memory = newMemory();
		const caster = createFighter(memory, monsterList[Monster.MANTOOZE], 1);
		const vulnerable = createFighter(memory, monsterList[Monster.MOUKTIZ], 0);
		const immune = createFighter(memory, monsterList[Monster.MANTOOZE], 0);
		const startingEnergy = caster.energy;

		const fight = createFight([caster, vulnerable, immune], scriptedRng([]));
		expect(activateSkill(fight, skillList[Skill.M_LAST_BREATH])).toBe(true);

		expect(hasStatus(vulnerable, FightStatus.POISONED)).toBe(true);
		expect(vulnerable.poisonedBy).toEqual({ id: caster.id, skill: Skill.M_LAST_BREATH, damage: 3 });
		expect(hasStatus(immune, FightStatus.POISONED)).toBe(false);
		expect(caster.energy).toBe(startingEnergy - 20);
	});

	it('keeps the group regeneration and the revival of dead allies', () => {
		const memory = newMemory();
		const mantooze = createFighter(memory, monsterList[Monster.MANTOOZE], 1);
		const woundedAlly = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const deadAlly = createFighter(memory, monsterList[Monster.MINIMOUK_2], 1);
		woundedAlly.hp = 10;
		deadAlly.hp = 0;

		const fight = createFight([mantooze, woundedAlly, deadAlly], scriptedRng([]));
		expect(activateEvent(fight, skillList[Skill.M_HEAL_GROUP])).toBe(true);

		expect(woundedAlly.hp).toBe(11);
		expect(deadAlly.hp).toBe(1);
	});
});

describe('Cuzcous guardians — Mouktiz (mosqui)', () => {
	it('keeps its historical identity and stats', () => {
		const mouktiz = monsterList[Monster.MOUKTIZ];
		expect(mouktiz.name).toBe('mosqui');
		expect(mouktiz.level).toBe(20);
		expect(mouktiz.hp).toBe(30);
		expect(mouktiz.bonus_defense).toBe(60);
	});

	it('has intangibility, the Minimouk summon and the initiative reset', () => {
		expect(monsterList[Monster.MOUKTIZ].skills).toEqual([
			Skill.M_UNTOUCHABLE,
			Skill.M_MOUKTIZ_SUMMON,
			Skill.M_INITIATIVE_RESET
		]);
	});

	it('configures the summon as in MT: event, 30% probability, priority 5, 20 energy', () => {
		const summon = skillList[Skill.M_MOUKTIZ_SUMMON];
		expect(summon.type).toBe(SkillType.E);
		expect(summon.probability).toBe(30);
		expect(summon.priority).toBe(5);
		expect(summon.energy).toBe(20);
		expect(summon.isBaseSkill).toBe(false);
		expect(summon.tree).toBeUndefined();
	});

	it('only Mouktiz uses the summon skill', () => {
		const users = allMonsterLikes().filter(m => m.skills?.includes(Skill.M_MOUKTIZ_SUMMON));
		expect(users.map(m => m.name)).toEqual(['mosqui']);
	});

	it('keeps intangibility (priority 10, 50%) and the initiative reset unchanged', () => {
		const untouchable = skillList[Skill.M_UNTOUCHABLE];
		expect(untouchable.priority).toBe(10);
		expect(untouchable.probability).toBe(50);
		expect(untouchable.energy).toBe(20);

		const reset = skillList[Skill.M_INITIATIVE_RESET];
		expect(reset.type).toBe(SkillType.S);
		expect(reset.probability).toBeUndefined();
	});

	it('keeps the speed and evasion bonuses', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		// Same fiche under an id without any monster bonus, used as a control.
		const control = createFighter(memory, { ...monsterList[Monster.MOUKTIZ], id: 'CONTROL' as Monster }, 1);

		expect(mouktiz.stats.speed.global).toBeCloseTo(control.stats.speed.global * 0.6);
		expect(mouktiz.stats.special.evasion).toBeCloseTo(control.stats.special.evasion * 1.2);
	});

	it('checks intangibility before the summon (priority order)', () => {
		const mouktiz = createFighter(newMemory(), monsterList[Monster.MOUKTIZ], 1);

		// Intangibility roll succeeds: the summon is never rolled.
		expect(eventSkillId(randomlyGetEvent(createFight([mouktiz], scriptedRng([0.49])), mouktiz))).toBe(
			Skill.M_UNTOUCHABLE
		);
	});

	it('selects the summon on a roll below 30 when intangibility fails', () => {
		const mouktiz = createFighter(newMemory(), monsterList[Monster.MOUKTIZ], 1);

		expect(eventSkillId(randomlyGetEvent(createFight([mouktiz], scriptedRng([0.5, 0.29])), mouktiz))).toBe(
			Skill.M_MOUKTIZ_SUMMON
		);
		expect(randomlyGetEvent(createFight([mouktiz], scriptedRng([0.5, 0.3])), mouktiz)).toBeNull();
	});

	it('rejects the summon without enough energy', () => {
		const mouktiz = createFighter(newMemory(), monsterList[Monster.MOUKTIZ], 1);
		mouktiz.energy = 19;

		// Both events cost 20: no roll is consumed.
		expect(randomlyGetEvent(createFight([mouktiz], scriptedRng([])), mouktiz)).toBeNull();
	});

	it('summons a MINIMOUK_2 on its own side, with a unique id, history steps and 20 energy', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const opponent = createFighter(memory, monsterList[Monster.MANTOOZE], 0);
		const startingEnergy = mouktiz.energy;

		// The summon creates a full monster, which consumes several tie-break rolls: a constant RNG keeps it deterministic.
		const fight = createFight([mouktiz, opponent], creationRng);
		expect(activateEvent(fight, skillList[Skill.M_MOUKTIZ_SUMMON])).toBe(true);

		expect(fight.fighters).toHaveLength(3);
		const minimouk = fight.fighters[2];
		expect(minimouk.name).toBe(monsterList[Monster.MINIMOUK_2].name);
		expect(minimouk.name).not.toBe(monsterList[Monster.MINIMOUK].name);
		expect(minimouk.type).toBe(FighterType.REINFORCEMENT);
		expect(minimouk.attacker).toBe(mouktiz.attacker);
		expect(minimouk.master).toBe(mouktiz.id);
		expect(minimouk.hp).toBe(monsterList[Monster.MINIMOUK_2].hp);
		expect(new Set(fight.fighters.map(f => f.id)).size).toBe(3);

		expect(fight.steps.map(step => step.action)).toEqual(['skillAnnounce', 'skillActivate', 'arrive']);
		expect(fight.steps[2]).toEqual({ action: 'arrive', fid: minimouk.id });
		expect(mouktiz.energy).toBe(startingEnergy - 20);
	});

	it('allows successive summons without artificial probability reduction or cap', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const opponent = createFighter(memory, monsterList[Monster.MANTOOZE], 0);
		const fight = createFight([mouktiz, opponent], creationRng);

		for (let i = 0; i < 3; i++) {
			mouktiz.energy = 100;
			expect(activateEvent(fight, skillList[Skill.M_MOUKTIZ_SUMMON])).toBe(true);
		}

		const summoned = fight.fighters.filter(f => f.master === mouktiz.id);
		expect(summoned).toHaveLength(3);
		expect(new Set(fight.fighters.map(f => f.id)).size).toBe(fight.fighters.length);
		expect(mouktiz.skills.find(s => s.id === Skill.M_MOUKTIZ_SUMMON)?.probability).toBe(30);
		summoned.forEach(minimouk =>
			expect(minimouk.skills.find(s => s.id === Skill.M_ALL_FOR_ONE)?.probability).toBe(
				skillList[Skill.M_ALL_FOR_ONE].probability
			)
		);
	});

	it('keeps intangibility working on allies', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const fight = createFight([mouktiz], scriptedRng([0]));

		expect(activateEvent(fight, skillList[Skill.M_UNTOUCHABLE])).toBe(true);
		expect(hasStatus(mouktiz, FightStatus.INTANGIBLE)).toBe(true);
	});

	it('lets the Mantooze group regeneration revive a summoned Minimouk', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const mantooze = createFighter(memory, monsterList[Monster.MANTOOZE], 1);
		const opponent = createFighter(memory, monsterList[Monster.MANTOOZE], 0);

		const summonFight = createFight([mouktiz, mantooze, opponent], creationRng);
		activateEvent(summonFight, skillList[Skill.M_MOUKTIZ_SUMMON]);
		const minimouk = summonFight.fighters.find(f => f.master === mouktiz.id);
		expect(minimouk).toBeDefined();
		minimouk!.hp = 0;

		// Mantooze plays: it must be first in the fighters list.
		const healFight = createFight([mantooze, mouktiz, opponent, minimouk!], scriptedRng([]));
		activateEvent(healFight, skillList[Skill.M_HEAL_GROUP]);
		expect(minimouk!.hp).toBe(1);
	});
});

describe('Cuzcous guardians — Minimouk collective attack', () => {
	const minimoukNames = new Set(['minimo', 'minim2']);
	const targetFiche: MonsterFiche = {
		...monsterList[Monster.MOUKTIZ],
		name: 'training-target',
		hp: 5000,
		skills: []
	};

	const createMinimouk = (memory: Memory, name: 'minimo' | 'minim2', teamIndex: 0 | 1) => {
		const fiche = name === 'minimo' ? monsterList[Monster.MINIMOUK] : monsterList[Monster.MINIMOUK_2];
		return name === 'minimo' ? createFighter(memory, fiche, teamIndex) : createReinforcement(memory, fiche, teamIndex);
	};

	const withTarget = (fighters: DetailedFight['fighters'], targetHp = 5000) => {
		const memory: Memory = { ...newMemory(), existingMonsters: fighters.length };
		const target = createFighter(memory, { ...targetFiche, hp: targetHp }, 1);
		const fight = createFight([...fighters, target], creationRng);
		fight.rules.enableStats = false;
		return { fight, target };
	};

	const collectiveAttackers = (fight: DetailedFight) =>
		fight.steps.flatMap(step =>
			step.action === 'moveTo' && 'skill' in step && step.skill === Skill.M_ALL_FOR_ONE ? [step.fid] : []
		);

	const execute = (fighters: DetailedFight['fighters']) => {
		const { fight } = withTarget(fighters);
		expect(activateSkill(fight, skillList[Skill.M_ALL_FOR_ONE])).toBe(true);
		return fight;
	};

	it('lets a lone ordinary Minimouk attack, including itself in the group', () => {
		const caster = createMinimouk(newMemory(), 'minimo', 0);
		expect(collectiveAttackers(execute([caster]))).toEqual([caster.id]);
	});

	it('lets a lone summoned Minimouk attack instead of wasting its activation', () => {
		const caster = createMinimouk(newMemory(), 'minim2', 0);
		expect(caster.type).toBe(FighterType.REINFORCEMENT);
		expect(collectiveAttackers(execute([caster]))).toEqual([caster.id]);
	});

	it('lets all ordinary Minimouks attack once', () => {
		const memory = newMemory();
		const members = [createMinimouk(memory, 'minimo', 0), createMinimouk(memory, 'minimo', 0)];
		expect(collectiveAttackers(execute(members))).toEqual(members.map(f => f.id));
	});

	it('lets all summoned Minimouks attack once', () => {
		const memory = newMemory();
		const members = [createMinimouk(memory, 'minim2', 0), createMinimouk(memory, 'minim2', 0)];
		expect(collectiveAttackers(execute(members))).toEqual(members.map(f => f.id));
	});

	it('supports a mixed group when the ordinary Minimouk is the caster', () => {
		const memory = newMemory();
		const members = [createMinimouk(memory, 'minimo', 0), createMinimouk(memory, 'minim2', 0)];
		expect(collectiveAttackers(execute(members))).toEqual(members.map(f => f.id));
	});

	it('supports a mixed group when the summoned Minimouk is the caster', () => {
		const memory = newMemory();
		const members = [createMinimouk(memory, 'minim2', 0), createMinimouk(memory, 'minimo', 0)];
		expect(collectiveAttackers(execute(members))).toEqual(members.map(f => f.id));
	});

	it('does not include other allied species', () => {
		const memory = newMemory();
		const caster = createMinimouk(memory, 'minimo', 0);
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 0);
		const fight = execute([caster, mouktiz]);
		expect(collectiveAttackers(fight)).toEqual([caster.id]);
	});

	it('excludes enemies, dead allies, escaped allies and fighters with infinite time', () => {
		const memory = newMemory();
		const caster = createMinimouk(memory, 'minimo', 0);
		const dead = createMinimouk(memory, 'minim2', 0);
		dead.hp = 0;
		const escaped = createMinimouk(memory, 'minim2', 0);
		escaped.escaped = true;
		const unavailable = createMinimouk(memory, 'minim2', 0);
		unavailable.time = Infinity;
		const enemy = createMinimouk(memory, 'minim2', 1);
		const fight = execute([caster, dead, escaped, unavailable, enemy]);
		expect(collectiveAttackers(fight)).toEqual([caster.id]);
	});

	it('allows a revived Minimouk to rejoin later collective attacks', () => {
		const memory = newMemory();
		const caster = createMinimouk(memory, 'minimo', 0);
		const summoned = createMinimouk(memory, 'minim2', 0);
		summoned.hp = 0;
		const { fight } = withTarget([caster, summoned]);
		expect(activateSkill(fight, skillList[Skill.M_ALL_FOR_ONE])).toBe(true);
		expect(collectiveAttackers(fight)).toEqual([caster.id]);

		fight.steps = [];
		fight.fighters = [summoned, caster, fight.fighters[2]!];
		summoned.energy = summoned.maxEnergy;
		caster.energy = caster.maxEnergy;
		expect(activateEvent(fight, skillList[Skill.M_HEAL_GROUP])).toBe(true);
		expect(summoned.hp).toBe(1);

		fight.steps = [];
		expect(activateSkill(fight, skillList[Skill.M_ALL_FOR_ONE])).toBe(true);
		expect(collectiveAttackers(fight)).toEqual([summoned.id, caster.id]);
	});

	it('selects the skill only when the caster has its energy cost', () => {
		const caster = createMinimouk(newMemory(), 'minim2', 0);
		caster.energy = 19;
		expect(randomlyGetSkill(createFight([caster], scriptedRng([])), caster)).toBeNull();
		caster.energy = 20;
		expect(randomlyGetSkill(createFight([caster], scriptedRng([0])), caster)?.id).toBe(Skill.M_ALL_FOR_ONE);
	});

	it('charges the caster for the skill and every participant for its assault', () => {
		const memory = newMemory();
		const caster = createMinimouk(memory, 'minimo', 0);
		const summoned = createMinimouk(memory, 'minim2', 0);
		caster.energy = summoned.energy = 100;
		const beforeCaster = caster.energy;
		const beforeSummoned = summoned.energy;
		const fight = execute([caster, summoned]);
		expect(caster.energy).toBeLessThan(beforeCaster);
		expect(summoned.energy).toBeLessThan(beforeSummoned);
		expect(beforeCaster - caster.energy).toBe(beforeSummoned - summoned.energy + 20);
	});

	it('resolves an invoker-only attack identically to an ordinary Minimouk attack', () => {
		const run = (name: 'minimo' | 'minim2') => {
			const memory = newMemory();
			const caster = createMinimouk(memory, name, 0);
			const target = createFighter(memory, { ...targetFiche, hp: 5000 }, 1);
			const fight = createFight([caster, target], mulberry32(9401));
			fight.rules.enableStats = false;
			activateSkill(fight, skillList[Skill.M_ALL_FOR_ONE]);
			return { targetHp: target.hp, casterEnergy: caster.energy };
		};
		expect(run('minim2')).toEqual(run('minimo'));
	});

	it('preserves participant initiative during the collective attack', () => {
		const memory = newMemory();
		const members = [createMinimouk(memory, 'minimo', 0), createMinimouk(memory, 'minim2', 0)];
		members[0]!.time = 10;
		members[1]!.time = 20;
		const times = members.map(f => f.time);
		execute(members);
		expect(members.map(f => f.time)).toEqual(times);
	});

	it('uses the ordinary Minimouk display key and same default size for both fiches', () => {
		const ordinary = monsterList[Monster.MINIMOUK];
		const summoned = monsterList[Monster.MINIMOUK_2];
		expect(summoned.display ?? summoned.name).toBe(ordinary.display ?? ordinary.name);
		expect(summoned.size).toBe(ordinary.size);
	});

	it('keeps summoned ids unique and on the Mouktiz side across repeated summons', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const opponent = createFighter(memory, monsterList[Monster.MANTOOZE], 0);
		const fight = createFight([mouktiz, opponent], creationRng);
		for (let i = 0; i < 2; i++) {
			mouktiz.energy = 100;
			activateEvent(fight, skillList[Skill.M_MOUKTIZ_SUMMON]);
		}
		const summoned = fight.fighters.filter(f => f.master === mouktiz.id);
		expect(summoned).toHaveLength(2);
		expect(summoned.every(f => f.attacker === mouktiz.attacker)).toBe(true);
		expect(new Set(fight.fighters.map(f => f.id)).size).toBe(fight.fighters.length);
	});

	it('keeps Destierro active for the generic summoned reinforcement', () => {
		const memory = newMemory();
		const mouktiz = createFighter(memory, monsterList[Monster.MOUKTIZ], 1);
		const opponent = createFighter(memory, monsterList[Monster.MANTOOZE], 0);
		opponent.items = [itemList[Item.BANISHMENT]];
		const fight = createFight([mouktiz, opponent], creationRng);
		activateEvent(fight, skillList[Skill.M_MOUKTIZ_SUMMON]);
		const summoned = fight.fighters.find(f => f.master === mouktiz.id);
		expect(summoned?.type).toBe(FighterType.REINFORCEMENT);
		expect(summoned?.escaped).toBe(true);
		expect(
			fight.steps.some(step => step.action === 'leave' && 'fighter' in step && step.fighter.id === summoned?.id)
		).toBe(true);
	});

	it('keeps ordinary capture restricted to MONSTER fighters', () => {
		const memory = newMemory();
		const catcher = createFighter(memory, monsterList[Monster.MINIMOUK], 0);
		const summoned = createMinimouk(memory, 'minim2', 1);
		const ordinary = createMinimouk(memory, 'minimo', 1);
		const fight = createFight([catcher, summoned, ordinary], creationRng);
		expect(getOpponents(fight, catcher, [FighterType.MONSTER]).map(f => f.id)).toEqual([ordinary.id]);
	});

	it('keeps invocations out of Dinoz reward-result records', () => {
		const memory = newMemory();
		const summoned = createMinimouk(memory, 'minim2', 0);
		const opponent = createFighter(memory, { ...targetFiche, hp: 1 }, 1);
		const result = generateFight(
			{
				seed: 'minimouk-reward-exclusion',
				rules: { ...MONSTER_FIGHT_RULES },
				attackerHasCook: false,
				defenderHasCook: false,
				initialDinozList: [],
				fighters: [summoned, opponent],
				place: PlaceEnum.ANYWHERE
			},
			PlaceEnum.ANYWHERE,
			mulberry32(9402)
		);
		expect(result.attackers).toEqual([]);
		expect(result.defenders).toEqual([]);
	});

	it('preserves Flam and Pira item invocations and leaves Pirask unchanged', () => {
		const memory = newMemory();
		const fighter = createFighter(memory, monsterList[Monster.MOUKTIZ], 0);
		const opponent = createFighter(memory, monsterList[Monster.MANTOOZE], 1);
		const fight = createFight([fighter, opponent], creationRng);
		activateEvent(fight, itemList[Item.SOS_FLAME]);
		activateEvent(fight, itemList[Item.PIRHANOZ_IN_BAG]);
		expect(fight.fighters.filter(f => f.type === FighterType.REINFORCEMENT).map(f => f.name)).toEqual([
			monsterList[Monster.FLAM].name,
			monsterList[Monster.PIRA].name
		]);
		expect(monsterList[Monster.PIRASK].skills).toEqual([Skill.M_FLIGHT]);
	});

	it('preserves the MONSTER-only same-name rule for other M_ALL_FOR_ONE users', () => {
		const memory = newMemory();
		const otherFiche: MonsterFiche = {
			...monsterList[Monster.MINIMOUK],
			name: 'other-collective-species',
			skills: [Skill.M_ALL_FOR_ONE]
		};
		const caster = createFighter(memory, otherFiche, 0);
		const ordinaryAlly = createFighter(memory, otherFiche, 0);
		const reinforcement = createReinforcement(memory, otherFiche, 0);
		const fight = execute([caster, ordinaryAlly, reinforcement]);
		expect(collectiveAttackers(fight)).toEqual([caster.id, ordinaryAlly.id]);
	});
});

describe('Cuzcous guardians — regressions', () => {
	it('leaves the ordinary Minimouk and MINIMOUK_2 fiches untouched', () => {
		expect(monsterList[Monster.MINIMOUK].name).toBe('minimo');
		expect(monsterList[Monster.MINIMOUK].skills).toEqual([Skill.M_ALL_FOR_ONE]);
		expect(monsterList[Monster.MINIMOUK_2].name).toBe('minim2');
		expect(monsterList[Monster.MINIMOUK_2].skills).toEqual([Skill.M_ALL_FOR_ONE]);
		expect(monsterList[Monster.MINIMOUK_2].hp).toBe(10);
	});

	it('keeps the Frukoptère flight behaviour', () => {
		const frukopter = createFighter(newMemory(), monsterList[Monster.FRUKOPTER], 1);
		expect(monsterList[Monster.FRUKOPTER].skills).toEqual([Skill.M_FRUKOPTER_FLIGHT]);
		expect(hasStatus(frukopter, FightStatus.KEEP_FLYING)).toBe(true);
	});

	it('keeps the other poison-immune monsters immune', () => {
		const demyomDefender = createFighter(newMemory(), bossList[Boss.DEMYOM_DEFENDER], 1);
		expect(hasStatus(demyomDefender, FightStatus.NO_POISON)).toBe(true);
	});

	it('does not grant poison immunity to the other Cuzcous guardians', () => {
		const memory = newMemory();
		for (const id of [Monster.MOUKTIZ, Monster.MINIMOUK, Monster.MINIMOUK_2, Monster.FRUKOPTER]) {
			expect(hasStatus(createFighter(memory, monsterList[id], 1), FightStatus.NO_POISON)).toBe(false);
		}
	});

	it('keeps the progressive probability reduction of M_RENFORTS (other summon skill)', () => {
		const memory = newMemory();
		memory.renfortApplied = 2;
		const fiche: MonsterFiche = { ...monsterList[Monster.MINIMOUK], skills: [Skill.M_RENFORTS] };
		const fighter = createFighter(memory, fiche, 1);
		const expected = Math.max(0, (skillList[Skill.M_RENFORTS].probability ?? 0) - 3.5 * 2);
		expect(fighter.skills.find(s => s.id === Skill.M_RENFORTS)?.probability).toBe(expected);
	});

	it('does not expose the new skill to Dinoz skill trees', () => {
		const summon = skillList[Skill.M_MOUKTIZ_SUMMON];
		expect(summon.activatable).toBe(false);
		expect(summon.unlockedFrom).toEqual([]);
		expect(summon.isSphereSkill).toBe(false);
	});

	it('ends a full seeded fight normally with summons (structural smoke test, not a balance measure)', () => {
		const rng = mulberry32(8);
		const memory = newMemory();
		const create = (fiche: MonsterFiche, teamIndex: 0 | 1) =>
			initializeMonster(memory, null, teamIndex, fiche, PlaceEnum.ANYWHERE, false, rng);
		const fighters = [
			create(monsterList[Monster.FRUKOPTER], 0),
			create(monsterList[Monster.MOUKTIZ], 1),
			create(monsterList[Monster.MANTOOZE], 1)
		];

		const result = generateFight(
			{
				seed: 'cuzcus-guardians-smoke',
				rules: { ...MONSTER_FIGHT_RULES },
				attackerHasCook: false,
				defenderHasCook: false,
				initialDinozList: [],
				fighters,
				place: PlaceEnum.ANYWHERE
			},
			PlaceEnum.ANYWHERE,
			rng
		);

		const summoned = result.fighters.filter(f => f.name === monsterList[Monster.MINIMOUK_2].name);
		expect(result.outcome === null).toBe(false);
		expect(summoned.length > 0).toBe(true);
		expect(summoned.every(f => f.attacker === false)).toBe(true);
		expect(new Set(result.fighters.map(f => f.id)).size).toBe(result.fighters.length);
	});
});
