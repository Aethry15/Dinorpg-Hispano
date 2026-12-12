import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

import { SkillVisualEffect } from '@dinorpg/core/models/enums/SkillVisualEffect.js';
import { DinoAction } from '@dinorpg/core/models/fight/transpiler.js';
import { skillList } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it } from 'vitest';

import { createShowcaseFight, SHOWCASE_BACKGROUNDS, SKILL_CHANCE } from '../../src/fight/showcaseFight.js';
import es from '../../src/i18n/locales/ES.json';

// The package only exposes its entry point, so the background list is read from its source file.
const packageRoot = dirname(createRequire(import.meta.url).resolve('@eternaltwin/dinorpg_animations/package.json'));
const bundled = new Set(
	[...readFileSync(resolve(packageRoot, 'src/gfx/backgrounds.js'), 'utf8').matchAll(/^\t(\w+): \{/gmu)].map(
		match => match[1]
	)
);

function translate(key: string): string {
	const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], es);
	return typeof value === 'string' ? value : key;
}

/** Small deterministic generator, so a failing draw can be reproduced from its seed. */
function seeded(seed: number) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
		return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
	};
}

describe('home page showcase fights', () => {
	it('only lists backgrounds the animation package bundles', () => {
		expect(bundled.size).toBeGreaterThan(50);
		expect([...SHOWCASE_BACKGROUNDS].filter(background => !bundled.has(background))).toEqual([]);
	});

	it('always stages a named Dinoz and monster on a named place with a bundled background', () => {
		const monsters = new Set<string>();
		for (let seed = 1; seed <= 300; seed++) {
			const { fight, dinoz, monster, place } = createShowcaseFight(translate, seeded(seed));
			expect(bundled.has(fight.bg ?? ''), `seed ${seed}: ${fight.bg}`).toBe(true);
			expect(translate(`place.name.${place}`), `seed ${seed}`).not.toBe(`place.name.${place}`);
			expect(dinoz).not.toBe('');
			expect(monster, `seed ${seed}`).not.toBe(es.fight.monster.unknown);
			monsters.add(monster);
		}
		expect(monsters.size).toBeGreaterThan(10);
	});

	it('ends every fight with the monster down and the Dinoz standing', () => {
		for (let seed = 1; seed <= 300; seed++) {
			const history = createShowcaseFight(translate, seeded(seed)).fight.history ?? [];
			const fighters = history.flatMap(step => (step.action === DinoAction.ADD ? [step.fighter] : []));
			expect(fighters.map(fighter => [fighter.fid, fighter.dino, fighter.side])).toEqual([
				[0, true, true],
				[1, false, false]
			]);
			expect(fighters[0]!.gfx).toMatch(/^[0-9A-Za-z]{13}000$/u);
			const life = fighters.map(fighter => fighter.life);
			for (const step of history) {
				if (step.action === DinoAction.DAMAGES) life[step.tid]! -= step.damages ?? 0;
				if (step.action === DinoAction.SKILL) for (const hit of step.details.targets) life[hit.id]! -= hit.life ?? 0;
			}
			expect(life[0], `seed ${seed}`).toBeGreaterThan(0);
			expect(life[1], `seed ${seed}`).toBeLessThanOrEqual(0);
			expect(history.filter(step => step.action === DinoAction.DEAD)).toEqual([{ action: DinoAction.DEAD, fid: 1 }]);
			expect(history.at(-1)?.action).toBe(DinoAction.FINISH);
		}
	});

	it('has the Dinoz use a skill it knows on half of its turns, announced by its name', () => {
		let turns = 0;
		let skillTurns = 0;
		for (let seed = 1; seed <= 300; seed++) {
			const { fight, skills } = createShowcaseFight(translate, seeded(seed));
			const known = skills.map(skill => translate(`skill.name.${skillList[skill].name}`));
			expect(skills.length, `seed ${seed}`).toBeGreaterThan(0);
			const history = fight.history ?? [];
			history.forEach((step, index) => {
				if (step.action === DinoAction.DAMAGES && step.fid === 0) turns++;
				if (step.action !== DinoAction.SKILL) return;
				turns++;
				skillTurns++;
				expect(step.details.fid).toBe(0);
				expect(step.skill, `seed ${seed}`).not.toBe(SkillVisualEffect.TODO);
				const announce = history[index - 1];
				expect(announce?.action).toBe(DinoAction.ANNOUNCE);
				if (announce?.action === DinoAction.ANNOUNCE) {
					expect(known, `seed ${seed}`).toContain(announce.message);
					expect(announce.message).not.toMatch(/^skill\.name\./u);
				}
			});
		}
		expect(SKILL_CHANCE).toBe(0.5);
		expect(skillTurns / turns).toBeGreaterThan(0.44);
		expect(skillTurns / turns).toBeLessThan(0.56);
	});
});
