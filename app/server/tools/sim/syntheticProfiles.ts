import { createHash } from 'node:crypto';

import { raceList } from '@dinorpg/core/models/dinoz/raceList.js';
import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { RaceEnum } from '@dinorpg/core/models/enums/Race.js';
import { Stat } from '@dinorpg/core/models/enums/SkillStat.js';
import { SkillTreeType } from '@dinorpg/core/models/enums/SkillTreeType.js';
import { SkillType } from '@dinorpg/core/models/enums/SkillType.js';
import type { SkillDetails } from '@dinorpg/core/models/skills/skillDetails.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { operatorProcess } from '@dinorpg/core/models/utils/operatorProcess.js';
import { getLevelXp } from '@dinorpg/core/utils/dinozUtils.js';

import { getRandomUpElement } from '../../src/utils/dinoz/getRandomUpElement.js';
import { hashStringToInt, mulberry32 } from '../../src/utils/prng.js';

export const SYNTHETIC_PROFILE_VERSION = 's1-v1';

export type ProfileId = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'X1' | 'X2' | 'X3';
export type BuildGoal = 'generalist' | 'anti-air' | 'offense' | 'defense' | 'seeded-unfavorable';
export type ElementName = 'fire' | 'wood' | 'water' | 'lightning' | 'air';

export interface LevelUpRecord {
	levelBefore: number;
	xpThresholdPaid: number;
	element: ElementName;
	offeredSkillIds: Skill[];
	offeredUnlockableSkillIds: Skill[];
	learnedSkillIds: Skill[];
	clearedUnlockableSkillIds: Skill[];
	statsAfter: {
		maxLife: number;
		elements: Record<ElementName, number>;
	};
}

export interface SyntheticDinozProfile {
	logicalId: string;
	version: string;
	raceId: RaceEnum;
	raceName: string;
	startingLevel: 1;
	level: number;
	progressionSeed: string;
	buildGoal: BuildGoal;
	elements: Record<ElementName, number>;
	maxLife: number;
	currentLife: number;
	display: string;
	skillIds: Skill[];
	levelUps: LevelUpRecord[];
	fingerprint: string;
}

export interface SyntheticCombatProfile {
	id: ProfileId;
	version: string;
	description: string;
	members: SyntheticDinozProfile[];
	fingerprint: string;
}

interface ProfileDefinition {
	id: Exclude<ProfileId, 'P5' | 'P6' | 'X3'>;
	race: RaceEnum;
	level: 27 | 30;
	seed: string;
	goal: BuildGoal;
	description: string;
}

const definitions: ProfileDefinition[] = [
	{
		id: 'P1',
		race: RaceEnum.HIPPOCLAMP,
		level: 27,
		seed: 'hispano-s1-p1-2026-v1',
		goal: 'generalist',
		description: 'Generalista equilibrado, nivel 27.'
	},
	{
		id: 'P2',
		race: RaceEnum.PTEROZ,
		level: 27,
		seed: 'hispano-s1-p2-2026-v1',
		goal: 'anti-air',
		description: 'Respuesta comprobable contra enemigos voladores, nivel 27.'
	},
	{
		id: 'P3',
		race: RaceEnum.PIGMOU,
		level: 30,
		seed: 'hispano-s1-p3-2026-v1',
		goal: 'offense',
		description: 'Especialización ofensiva legítima, nivel 30.'
	},
	{
		id: 'P4',
		race: RaceEnum.FEROSS,
		level: 30,
		seed: 'hispano-s1-p4-2026-v1',
		goal: 'defense',
		description: 'Especialización defensiva legítima, nivel 30.'
	},
	{
		id: 'X1',
		race: RaceEnum.HIPPOCLAMP,
		level: 27,
		seed: 'hispano-s1-x1-unfavorable-v1',
		goal: 'seeded-unfavorable',
		description: 'Trayectoria aleatoria válida menos optimizada; no elimina mejoras.'
	},
	{
		id: 'X2',
		race: RaceEnum.PIGMOU,
		level: 30,
		seed: 'hispano-s1-x2-optimized-v1',
		goal: 'offense',
		description: 'Progresión favorable enfocada en daño, sin ventajas externas.'
	}
];

const elementFields: {
	name: ElementName;
	element: ElementType;
	raceChance: keyof (typeof raceList)[RaceEnum]['upChance'];
	skillStat: string;
}[] = [
	{ name: 'fire', element: ElementType.FIRE, raceChance: 'fire', skillStat: Stat.FIRE_ELEMENT },
	{ name: 'wood', element: ElementType.WOOD, raceChance: 'wood', skillStat: Stat.WOOD_ELEMENT },
	{ name: 'water', element: ElementType.WATER, raceChance: 'water', skillStat: Stat.WATER_ELEMENT },
	{ name: 'lightning', element: ElementType.LIGHTNING, raceChance: 'lightning', skillStat: Stat.LIGHTNING_ELEMENT },
	{ name: 'air', element: ElementType.AIR, raceChance: 'air', skillStat: Stat.AIR_ELEMENT }
];

const canonicalize = (value: unknown): string => {
	if (value === null) return 'null';
	if (value === undefined) return 'undefined';
	if (typeof value === 'number' && !Number.isFinite(value)) return JSON.stringify(String(value));
	if (typeof value === 'bigint') return JSON.stringify(`${value.toString()}n`);
	if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number')
		return JSON.stringify(value) as string;
	if (typeof value === 'symbol' || typeof value === 'function') return JSON.stringify(String(value));
	if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
	if (value !== null && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record)
			.sort()
			.map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
			.join(',')}}`;
	}
	return JSON.stringify(value);
};

const fingerprint = (value: unknown): string => createHash('sha256').update(canonicalize(value)).digest('hex');

const initialRaceSkills = (raceId: RaceEnum): Skill[] =>
	Object.values(skillList)
		.filter(skill => skill.isBaseSkill && skill.raceId?.includes(raceId))
		.map(skill => skill.id)
		.sort((a, b) => a - b);

const isLearnable = (skill: SkillDetails, raceId: RaceEnum, owned: Set<Skill>): boolean =>
	skill.tree === SkillTreeType.VANILLA &&
	skill.unlockedFrom?.every(prerequisite => owned.has(prerequisite)) === true &&
	!skill.isSphereSkill &&
	!owned.has(skill.id) &&
	(!skill.raceId || skill.raceId.includes(raceId));

const getOptions = (raceId: RaceEnum, owned: Set<Skill>, pendingUnlockables: Set<Skill>) => {
	const unlockables = [...pendingUnlockables]
		.map(skillId => skillList[skillId])
		.filter((skill): skill is SkillDetails => Boolean(skill) && skill.tree === SkillTreeType.VANILLA);
	const learnables = Object.values(skillList).filter(
		skill => isLearnable(skill, raceId, owned) && !pendingUnlockables.has(skill.id)
	);
	return { learnables, unlockables };
};

const skillScore = (skill: SkillDetails, goal: BuildGoal, seed: string): number => {
	if (goal === 'anti-air' && skill.id === Skill.SAUT) return 10_000;
	if (goal === 'anti-air' && skill.id === Skill.AGILITE) return 9_000;
	if (goal === 'seeded-unfavorable') return mulberry32(hashStringToInt(`${seed}:${skill.id}`))();

	const effects = Object.entries(skill.effects ?? {});
	const scoreEffect = ([stat, effect]: [string, unknown]): number => {
		const value = effect as { operator?: string; value?: number };
		if (goal === 'offense') {
			if (stat.toLowerCase().includes('assault')) return 80 + Math.abs(value.value ?? 0);
			if (stat.toLowerCase().includes('initiative') || stat.toLowerCase().includes('speed')) return 15;
			return 0;
		}
		if (goal === 'defense') {
			if (stat === Stat.MAX_HP) return 50 + (value.value ?? 0);
			if (stat === Stat.ARMOR || stat.toLowerCase().includes('defense') || stat.toLowerCase().includes('evasion'))
				return 60 + Math.abs(value.value ?? 0);
			if (stat === Stat.HP_REGEN) return 20 + (value.value ?? 0);
			return 0;
		}
		return stat === Stat.MAX_HP || stat === Stat.ARMOR || stat.toLowerCase().includes('defense') ? 25 : 10;
	};

	const classBonus =
		goal === 'offense'
			? skill.type === SkillType.A
				? 25
				: skill.type === SkillType.P
					? 12
					: 0
			: goal === 'defense'
				? skill.type === SkillType.P
					? 22
					: skill.type === SkillType.S
						? 10
						: 0
				: skill.type === SkillType.U
					? -1_000
					: 8;
	return classBonus + effects.reduce((sum, effect) => sum + scoreEffect(effect), 0) + (skill.probability ?? 0) / 100;
};

const chooseSkills = (
	goal: BuildGoal,
	raceId: RaceEnum,
	element: ElementType,
	seed: string,
	learnables: SkillDetails[],
	unlockables: SkillDetails[]
): { learned: Skill[]; cleared: Skill[] } => {
	const onElement = (skill: SkillDetails) => skill.element.includes(element);
	const generalistExclusions = new Set([Skill.SAUT, Skill.MAITRE_LEVITATEUR, Skill.ENVOL, Skill.TORNADE]);
	const allowedForGoal = (skill: SkillDetails) =>
		skill.type !== SkillType.U && !(goal === 'generalist' && generalistExclusions.has(skill.id));
	const availableLearnables = learnables.filter(onElement).filter(allowedForGoal);
	const availableUnlockables = unlockables.filter(onElement);
	if (availableLearnables.length === 0) {
		return { learned: [], cleared: availableUnlockables.map(skill => skill.id).sort((a, b) => a - b) };
	}
	if (goal === 'seeded-unfavorable') {
		const sorted = [...availableLearnables].sort((a, b) => a.id - b.id);
		const random = mulberry32(hashStringToInt(`${seed}:${raceId}:${element}`));
		return { learned: [sorted[Math.floor(random() * sorted.length)].id], cleared: [] };
	}
	return {
		learned: [
			[...availableLearnables].sort((a, b) => skillScore(b, goal, seed) - skillScore(a, goal, seed) || a.id - b.id)[0]
				.id
		],
		cleared: []
	};
};

const makeIndividual = (
	definition: ProfileDefinition,
	logicalId = definition.id,
	progressionSeed = definition.seed
): SyntheticDinozProfile => {
	const race = raceList[definition.race];
	const owned = new Set<Skill>(initialRaceSkills(definition.race));
	const pendingUnlockables = new Set<Skill>();
	const elements: Record<ElementName, number> = {
		fire: race.nbrFire,
		wood: race.nbrWood,
		water: race.nbrWater,
		lightning: race.nbrLightning,
		air: race.nbrAir
	};
	let maxLife = 100;
	const levelUps: LevelUpRecord[] = [];

	for (let level = 1; level < definition.level; level++) {
		const { learnables, unlockables } = getOptions(definition.race, owned, pendingUnlockables);
		const weightedUpChance: typeof race.upChance = {
			fire: 0,
			wood: 0,
			water: 0,
			lightning: 0,
			air: 0
		};
		for (const field of elementFields) {
			weightedUpChance[field.raceChance] =
				learnables.some(skill => skill.element.includes(field.element)) ||
				unlockables.some(skill => skill.element.includes(field.element))
					? race.upChance[field.raceChance]
					: 0;
		}
		const elementId = getRandomUpElement(weightedUpChance, `${progressionSeed}:level:${level}`);
		const element = elementFields.find(field => field.element === elementId);
		if (!element) throw new Error(`Invalid progress element ${elementId} for ${logicalId} at level ${level}`);
		const offeredSkills = learnables
			.filter(skill => skill.element.includes(element.element))
			.map(skill => skill.id)
			.sort((a, b) => a - b);
		const offeredUnlockables = unlockables
			.filter(skill => skill.element.includes(element.element))
			.map(skill => skill.id)
			.sort((a, b) => a - b);
		const selected = chooseSkills(
			definition.goal,
			definition.race,
			element.element,
			`${progressionSeed}:level:${level}`,
			learnables,
			unlockables
		);
		if (
			selected.learned.some(skillId => !offeredSkills.includes(skillId)) ||
			selected.cleared.some(skillId => !offeredUnlockables.includes(skillId))
		) {
			throw new Error(`Invalid skill choice for ${logicalId} at level ${level}`);
		}
		elements[element.name] += 1;
		for (const skillId of selected.cleared) pendingUnlockables.delete(skillId);
		for (const skillId of selected.learned) {
			const skill = skillList[skillId];
			if (!skill) throw new Error(`Unknown learned skill ${skillId}`);
			owned.add(skillId);
			maxLife = applyPersistedSkillEffectsAndGetMaxLife(skill, maxLife, elements);
			for (const unlocked of Object.values(skillList)) {
				if (
					unlocked.unlockedFrom?.includes(skillId) &&
					unlocked.unlockedFrom.every(prerequisite => owned.has(prerequisite)) &&
					!owned.has(unlocked.id) &&
					(!unlocked.raceId || unlocked.raceId.includes(definition.race))
				) {
					pendingUnlockables.add(unlocked.id);
				}
			}
		}
		levelUps.push({
			levelBefore: level,
			xpThresholdPaid: getLevelXp(level),
			element: element.name,
			offeredSkillIds: offeredSkills,
			offeredUnlockableSkillIds: offeredUnlockables,
			learnedSkillIds: selected.learned,
			clearedUnlockableSkillIds: selected.cleared,
			statsAfter: { maxLife, elements: { ...elements } }
		});
	}

	const display = `${race.swfLetter}${'0'.repeat(14)}`;
	const unsigned = {
		logicalId,
		version: SYNTHETIC_PROFILE_VERSION,
		raceId: definition.race,
		raceName: race.name,
		startingLevel: 1 as const,
		level: definition.level,
		progressionSeed,
		buildGoal: definition.goal,
		elements,
		maxLife,
		currentLife: maxLife,
		display,
		skillIds: [...owned].sort((a, b) => a - b),
		levelUps
	};
	return { ...unsigned, fingerprint: fingerprint(unsigned) };
};

const applyPersistedSkillEffectsAndGetMaxLife = (
	skill: SkillDetails,
	maxLife: number,
	elements: Record<ElementName, number>
): number => {
	const state = { maxLife, elements };
	for (const [stat, effect] of Object.entries(skill.effects ?? {})) {
		const elementField = elementFields.find(candidate => candidate.skillStat === stat);
		if (stat === Stat.MAX_HP) state.maxLife = operatorProcess(state.maxLife, effect);
		if (elementField) state.elements[elementField.name] = operatorProcess(state.elements[elementField.name], effect);
	}
	return state.maxLife;
};

const withMember = (id: string, source: SyntheticDinozProfile, currentLife = source.maxLife): SyntheticDinozProfile => {
	const unsigned = { ...structuredClone(source), logicalId: id, currentLife };
	delete (unsigned as Partial<SyntheticDinozProfile>).fingerprint;
	return { ...unsigned, fingerprint: fingerprint(unsigned) };
};

const buildGroup = (
	id: 'P5' | 'P6' | 'X3',
	sources: SyntheticDinozProfile[],
	description: string,
	halfLife = false
): SyntheticCombatProfile => {
	const members = sources.map((source, index) => {
		const life = halfLife ? Math.floor(source.maxLife / 2) : source.maxLife;
		return withMember(`${id}-${index + 1}-${source.logicalId}`, source, life);
	});
	const unsigned = { id, version: SYNTHETIC_PROFILE_VERSION, description, members };
	return { ...unsigned, fingerprint: fingerprint(unsigned) };
};

export const generateSyntheticProfiles = (): SyntheticCombatProfile[] => {
	const individuals = new Map<ProfileDefinition['id'], SyntheticDinozProfile>();
	for (const definition of definitions) {
		let generated: SyntheticDinozProfile | undefined;
		for (let attempt = 0; attempt < 2_000 && !generated; attempt++) {
			const seed = attempt === 0 ? definition.seed : `${definition.seed}:candidate:${attempt}`;
			try {
				generated = makeIndividual(definition, definition.id, seed);
			} catch (error) {
				if (!(error instanceof Error) || !error.message.includes('requires excluded skill')) throw error;
			}
		}
		if (!generated) throw new Error(`Unable to find a progression without account skills for ${definition.id}`);
		individuals.set(definition.id, generated);
	}
	const p1 = individuals.get('P1')!;
	const p2 = individuals.get('P2')!;
	const p4 = individuals.get('P4')!;
	const profiles: SyntheticCombatProfile[] = definitions.map(definition => {
		const member = individuals.get(definition.id)!;
		const unsigned = {
			id: definition.id,
			version: SYNTHETIC_PROFILE_VERSION,
			description: definition.description,
			members: [member]
		};
		return { ...unsigned, fingerprint: fingerprint(unsigned) };
	});
	profiles.push(buildGroup('P5', [p1, p4], 'Dúo complementario: copias independientes de P1 y P4.'));
	profiles.push(buildGroup('P6', [p1, p2, p4], 'Grupo equilibrado: copias independientes de P1, P2 y P4.'));
	const p6 = profiles.find(profile => profile.id === 'P6')!;
	profiles.push(
		buildGroup(
			'X3',
			p6.members,
			'Grupo debilitado: copia independiente de P6 con aproximadamente 50 % de PV actuales.',
			true
		)
	);
	return profiles.sort((a, b) => a.id.localeCompare(b.id));
};

export const buildCombatTeam = (
	profile: SyntheticCombatProfile,
	firstId = 100_000
): import('../../src/utils/fight/fight.mapper.js').DinozToGetFighter[] =>
	profile.members.map((member, index) => ({
		id: firstId + index,
		userId: `synthetic-${profile.id}`,
		name: `${profile.id} ${member.logicalId}`,
		level: member.level,
		life: member.currentLife,
		maxLife: member.maxLife,
		nbrUpFire: member.elements.fire,
		nbrUpWood: member.elements.wood,
		nbrUpWater: member.elements.water,
		nbrUpLightning: member.elements.lightning,
		nbrUpAir: member.elements.air,
		display: member.display,
		items: [],
		skills: member.skillIds.map(skillId => ({ skillId })),
		status: [],
		catches: []
	}));

export const validateSyntheticProfile = (profile: SyntheticCombatProfile): string[] => {
	const errors: string[] = [];
	if (profile.version !== SYNTHETIC_PROFILE_VERSION) errors.push('unknown profile version');
	if (profile.members.length === 0) errors.push('profile has no members');
	const logicalIds = profile.members.map(member => member.logicalId);
	if (new Set(logicalIds).size !== logicalIds.length) errors.push('duplicate member logical id');
	for (const member of profile.members) {
		if (member.levelUps.length !== member.level - 1) errors.push(`${member.logicalId}: incomplete level history`);
		if (member.currentLife <= 0 || member.currentLife > member.maxLife)
			errors.push(`${member.logicalId}: invalid current HP`);
		if (member.skillIds.some(skillId => skillList[skillId]?.type === SkillType.U))
			errors.push(`${member.logicalId}: account skill forbidden`);
		if (member.skillIds.some(skillId => !skillList[skillId])) errors.push(`${member.logicalId}: unknown skill`);
		if (member.levelUps.some(step => step.xpThresholdPaid !== getLevelXp(step.levelBefore)))
			errors.push(`${member.logicalId}: invalid XP threshold`);
		const known = new Set<Skill>(initialRaceSkills(member.raceId));
		const pendingUnlockables = new Set<Skill>();
		const race = raceList[member.raceId];
		const elements: Record<ElementName, number> = {
			fire: race.nbrFire,
			wood: race.nbrWood,
			water: race.nbrWater,
			lightning: race.nbrLightning,
			air: race.nbrAir
		};
		let maxLife = 100;
		for (const [index, step] of member.levelUps.entries()) {
			const field = elementFields.find(candidate => candidate.name === step.element);
			if (!field) {
				errors.push(`${member.logicalId}: invalid progress element`);
				continue;
			}
			if (step.levelBefore !== index + 1) errors.push(`${member.logicalId}: level sequence gap`);
			const options = getOptions(member.raceId, known, pendingUnlockables);
			const expectedLearnables = options.learnables
				.filter(skill => skill.element.includes(field.element))
				.map(skill => skill.id)
				.sort((a, b) => a - b);
			const expectedUnlockables = options.unlockables
				.filter(skill => skill.element.includes(field.element))
				.map(skill => skill.id)
				.sort((a, b) => a - b);
			if (canonicalize(expectedLearnables) !== canonicalize(step.offeredSkillIds))
				errors.push(`${member.logicalId}: offered skills mismatch`);
			if (canonicalize(expectedUnlockables) !== canonicalize(step.offeredUnlockableSkillIds))
				errors.push(`${member.logicalId}: offered unlockables mismatch`);
			if (step.learnedSkillIds.some(skillId => !step.offeredSkillIds.includes(skillId)))
				errors.push(`${member.logicalId}: learned skill was not offered`);
			if (step.clearedUnlockableSkillIds.some(skillId => !step.offeredUnlockableSkillIds.includes(skillId)))
				errors.push(`${member.logicalId}: cleared unlockable was not offered`);
			if (step.learnedSkillIds.length > 0 && step.clearedUnlockableSkillIds.length > 0)
				errors.push(`${member.logicalId}: mixed incompatible level-up actions`);
			if (step.offeredUnlockableSkillIds.some(skillId => !pendingUnlockables.has(skillId)))
				errors.push(`${member.logicalId}: unlockable offer absent from progression state`);
			if (
				step.clearedUnlockableSkillIds.length > 0 &&
				step.clearedUnlockableSkillIds.length !== step.offeredUnlockableSkillIds.length
			)
				errors.push(`${member.logicalId}: partial unlockable acknowledgement`);
			for (const skillId of step.clearedUnlockableSkillIds) pendingUnlockables.delete(skillId);
			elements[field.name] += 1;
			for (const skillId of step.learnedSkillIds) {
				const skill = skillList[skillId];
				if (!skill) {
					errors.push(`${member.logicalId}: unknown skill in history`);
					continue;
				}
				if (skill.unlockedFrom?.some(prerequisite => !known.has(prerequisite)))
					errors.push(`${member.logicalId}: unmet prerequisite for ${skill.name}`);
				if (skill.raceId && !skill.raceId.includes(member.raceId))
					errors.push(`${member.logicalId}: race-restricted skill mismatch`);
				known.add(skillId);
				maxLife = applyPersistedSkillEffectsAndGetMaxLife(skill, maxLife, elements);
				for (const unlocked of Object.values(skillList)) {
					if (
						unlocked.unlockedFrom?.includes(skillId) &&
						unlocked.unlockedFrom.every(prerequisite => known.has(prerequisite)) &&
						!known.has(unlocked.id) &&
						(!unlocked.raceId || unlocked.raceId.includes(member.raceId))
					) {
						pendingUnlockables.add(unlocked.id);
					}
				}
			}
			if (step.statsAfter.maxLife !== maxLife || canonicalize(step.statsAfter.elements) !== canonicalize(elements))
				errors.push(`${member.logicalId}: stat history mismatch`);
		}
		if (known.size !== new Set(member.skillIds).size || [...known].some(skill => !member.skillIds.includes(skill)))
			errors.push(`${member.logicalId}: skill history mismatch`);
		if (maxLife !== member.maxLife || canonicalize(elements) !== canonicalize(member.elements))
			errors.push(`${member.logicalId}: final stats mismatch`);
		const { fingerprint: _fingerprint, ...unsigned } = member;
		if (fingerprint(unsigned) !== member.fingerprint) errors.push(`${member.logicalId}: fingerprint mismatch`);
	}
	const { fingerprint: _fingerprint, ...unsigned } = profile;
	if (fingerprint(unsigned) !== profile.fingerprint) errors.push(`${profile.id}: fingerprint mismatch`);
	return errors;
};
