import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { type Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { z } from 'zod';

import type { DemonShopProfile } from '../../../../prisma/index.js';
import { getLearnableSkills } from '../../utils/dinoz/level.mapper.js';
import { applySkillToDinoz } from '../../utils/dinoz/skillParser.js';
import { hashStringToInt, mulberry32 } from '../../utils/prng.js';

const rollRules = z.array(z.strictObject({
	element: z.int().min(ElementType.FIRE).max(ElementType.AIR),
	tier: z.union([z.literal(1), z.literal(2)]),
	count: z.int().min(1).max(3),
	openBranches: z.boolean().optional()
}));

export function createDemonStartingProfile(profile: DemonShopProfile, display: string) {
	const stats = {
		nbrUpFire: profile.fire,
		nbrUpWood: profile.wood,
		nbrUpWater: profile.water,
		nbrUpLightning: profile.lightning,
		nbrUpAir: profile.air
	};
	const effectsStats = { ...stats, id: 0, maxLife: 100 };
	const skills = profile.racialSkillIds.map(skillId => ({ skillId }));
	const openedParents = new Set<number>();
	const learnedSkillIds: Skill[] = [];
	const random = mulberry32(hashStringToInt(`demon-shop:race-profile:${profile.raceId}:${display}`));
	const dinoz = { raceId: profile.raceId, skills, status: [], unlockableSkills: [] };
	for (const roll of rollRules.parse(profile.skillRolls)) {
		const candidates = getLearnableSkills(dinoz, roll.element).filter(candidate =>
			candidate.element.length === 1 && Math.trunc(candidate.skillId / 100) % 10 === roll.tier
		);
		if (candidates.length < roll.count) {
			throw new Error(`Invalid starting skill pool for demon race ${profile.raceId}`);
		}
		const chosen = candidates.length === roll.count
			? candidates
			: Array.from({ length: roll.count }, () => candidates.splice(Math.floor(random() * candidates.length), 1)[0]);
		for (const { skillId } of chosen) {
			skills.push({ skillId });
			learnedSkillIds.push(skillId);
			if (roll.openBranches) openedParents.add(skillId);
			const effects = skillList[skillId].effects;
			if (effects) applySkillToDinoz(effects, effectsStats);
		}
	}

	// An open branch allows learning its next skill directly. Other eligible children
	// still require the game's normal unlock step. The preview shows the learned set.
	const unlockableSkillIds = getLearnableSkills(dinoz)
		.filter(({ skillId }) => skillList[skillId].unlockedFrom?.some(parent => !openedParents.has(parent)))
		.map(({ skillId }) => skillId);

	const { maxLife } = effectsStats;
	return {
		stats: { ...stats, maxLife, life: maxLife, level: 10 },
		skillIds: skills.map(skill => skill.skillId),
		learnedSkillIds,
		unlockableSkillIds
	};
}

