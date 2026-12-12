import { SkillVisualEffect } from '@dinorpg/core/models/enums/SkillVisualEffect.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FighterRecap } from '@dinorpg/core/models/fight/fightResult.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import type { FightStep, StepFighter } from '@dinorpg/core/models/fight/fightStep.js';
import { AuraFxType, DinoAction, LifeEffect, StatusEffect } from '@dinorpg/core/models/fight/transpiler.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import {
	resolveFighterDisplay,
	resolveFighterSize,
	resolveMonsterName,
	transpileFight
} from '../../src/fight/transpileFight';
import DE from '../../src/i18n/locales/DE.json';
import EN from '../../src/i18n/locales/EN.json';
import ES from '../../src/i18n/locales/ES.json';
import FR from '../../src/i18n/locales/FR.json';

const keys = [
	'frking',
	'frutox',
	'muking',
	'mugard',
	'veginf',
	'cuzbos',
	'singmu',
	'singm2',
	'minimo',
	'minim2',
	'mosqui',
	'mantoo',
	'ffrutx',
	'goupignon',
	'goupi',
	'pira'
];

const recap = (fixture: Partial<FighterRecap> = {}): FighterRecap => ({
	id: 1,
	type: FighterType.DINOZ,
	name: 'Brizna',
	display: 'dinoz:demo',
	attacker: true,
	maxHp: 100,
	startingHp: 100,
	energy: 100,
	maxEnergy: 100,
	energyRecovery: 1,
	...fixture
});
const t = (key: string) => key;
const owner: StepFighter = { id: 1, type: FighterType.DINOZ, name: 'Brizna', attacker: true };
const caught: StepFighter = { id: 2, type: FighterType.MONSTER, name: 'goupignon', attacker: true };

const frutoxReveal = (): FightStep[] => [
	{ action: 'cursed', fighter: owner },
	{ action: 'setCostume', fighter: owner, costume: monsterList.FRUTOX_DEFENDER.name }
];

describe('Demyom victory appearance', () => {
	it('projects one Demyom group attack and uses its recorded damage in the Frutox reveal', () => {
		const demyom = -1;
		const second = 3;
		const history: FightStep[] = [
			{ action: 'arrive', fid: owner.id },
			{ action: 'arrive', fid: second },
			{ action: 'arrive', fid: demyom },
			{ action: 'addStatus', fighter: owner, status: FightStatus.INTANGIBLE },
			{
				action: 'skillActivate',
				fid: demyom,
				skill: Skill.M_DEMYOM_ATTACK,
				targets: [
					{ tid: second, damages: 4 },
					{ tid: owner.id, damages: 7 }
				]
			},
			{ action: 'heal', fighter: owner, hp: 2, fx: LifeEffect.Heal },
			...frutoxReveal()
		];
		const original = structuredClone(history);
		const visual = transpileFight(
			[
				recap({ startingHp: 93 }),
				recap({ id: second }),
				recap({ id: demyom, type: FighterType.MONSTER, name: 'cuzbos', display: 'singmu', attacker: false })
			],
			history,
			t,
			true
		);

		expect(
			visual?.filter(step => step.action === DinoAction.SKILL && step.skill !== SkillVisualEffect.AURA)
		).toMatchObject([
			{
				action: DinoAction.SKILL,
				skill: SkillVisualEffect.CREPUSCULE,
				details: {
					fid: demyom,
					targets: [
						{ id: second, life: 4 },
						{ id: owner.id, life: 7 }
					]
				}
			}
		]);
		expect(visual?.filter(step => step.action === DinoAction.ADD).at(-1)).toMatchObject({
			fighter: { fid: owner.id, gfx: 'frutox', life: 88, maxLife: 100 }
		});
		expect(visual?.filter(step => step.action === DinoAction.FINISH)).toHaveLength(1);
		expect(history).toEqual(original);
	});

	it('projects the original black aura and one Frutox reveal before continued healing and the cartela', () => {
		const history: FightStep[] = [
			{ action: 'arrive', fid: owner.id },
			{ action: 'arrive', fid: caught.id },
			{ action: 'addStatus', fighter: owner, status: FightStatus.INTANGIBLE },
			{ action: 'addStatus', fighter: owner, status: FightStatus.ASLEEP },
			{ action: 'removeStatus', fighter: owner, status: FightStatus.ASLEEP },
			{ action: 'looseHp', fid: owner.id, hp: 11, fx: LifeEffect.Normal },
			{ action: 'skillActivate', fid: caught.id, skill: Skill.BOULE_DE_FEU, targets: [{ tid: owner.id, damages: 5 }] },
			{ action: 'heal', fighter: owner, hp: 3, fx: LifeEffect.Heal },
			...frutoxReveal(),
			{ action: 'heal', fighter: owner, hp: 8, fx: LifeEffect.Heal }
		];
		const original = structuredClone(history);
		const visual = transpileFight(
			[recap({ energy: 65, maxEnergy: 97 }), recap({ id: caught.id, type: FighterType.MONSTER })],
			history,
			t,
			true,
			undefined,
			{ type: 'message', text: 'fight.victory' },
			false,
			'victory'
		);
		const aura = visual?.findIndex(
			action => action.action === DinoAction.SKILL && action.skill === SkillVisualEffect.AURA
		);
		expect(aura).toBeGreaterThan(0);
		expect(visual?.slice(aura!, aura! + 6)).toMatchObject([
			{ action: DinoAction.SKILL, details: { fid: 1, type: AuraFxType.Line, color: '0x000000' } },
			{ action: DinoAction.ESCAPE, fid: 1 },
			{
				action: DinoAction.ADD,
				fighter: { fid: 1, gfx: 'frutox', life: 87, maxLife: 100, dino: false, side: true, name: 'Brizna' }
			},
			{ action: DinoAction.MAXENERGY, fighters: [{ fid: 1, energy: 97 }] },
			{ action: DinoAction.ENERGY, fighters: [{ fid: 1, energy: 65 }] },
			{ action: DinoAction.STATUS, fid: 1, status: StatusEffect.Intang }
		]);
		expect(visual?.slice(-3)).toMatchObject([
			{ action: DinoAction.REGEN, fid: 1, amount: 8 },
			{ action: DinoAction.TEXT, message: 'fight.victory' },
			{ action: DinoAction.FINISH }
		]);
		expect(history).toEqual(original);
	});

	it.each([Monster.VEGETOX_GUARD, Monster.GOBLIN])('leaves equipped costume %s in front of the curse', costume => {
		const history: FightStep[] = [
			{ action: 'prepare', dinozList: [{ fid: owner.id, statusList: [], costume }], monsterList: [] },
			...frutoxReveal()
		];
		const visual = transpileFight([recap()], history, t, true);
		expect(visual?.filter(action => action.action === DinoAction.ADD)).toMatchObject([
			{ fighter: { gfx: monsterList[costume].display || monsterList[costume].name } }
		]);
		expect(visual).toContainEqual({
			action: DinoAction.SKILL,
			skill: SkillVisualEffect.AURA,
			details: { fid: owner.id, type: AuraFxType.Line, color: '0x000000' }
		});
		expect(visual?.some(action => action.action === DinoAction.ESCAPE)).toBe(false);
	});

	it('reveals an existing curse after legitimate costume loss with one reentry and the recorded life', () => {
		const history: FightStep[] = [
			{
				action: 'prepare',
				dinozList: [{ fid: owner.id, statusList: [FightStatus.FLYING], costume: Monster.VEGETOX_GUARD }],
				monsterList: []
			},
			{ action: 'loseCostume', fid: owner.id, currentHp: 31 },
			{ action: 'setCostume', fighter: owner, costume: 'frutox' }
		];
		const visual = transpileFight([recap({ costume: monsterList.FRUTOX_DEFENDER })], history, t, false);
		expect(
			visual?.filter(action => action.action === DinoAction.ADD || action.action === DinoAction.ESCAPE)
		).toMatchObject([
			{ action: DinoAction.ADD, fighter: { gfx: 'mugard' } },
			{ action: DinoAction.ESCAPE, fid: 1 },
			{ action: DinoAction.ADD, fighter: { fid: 1, gfx: 'frutox', life: 31 } }
		]);
		expect(visual?.at(-2)).toEqual({ action: DinoAction.STATUS, fid: 1, status: StatusEffect.Fly });
	});

	it.each(['leave', 'death'] as const)(
		'keeps the FINISH after a %s without targeting a missing or dead model',
		action => {
			const history: FightStep[] = [
				{ action: 'arrive', fid: owner.id },
				{ action, fighter: owner },
				...frutoxReveal(),
				{ action: 'fightText', text: { type: 'message', text: 'fight.ending' } }
			];
			const visual = transpileFight([recap()], history, t, true);
			expect(visual?.filter(step => step.action === DinoAction.ADD)).toHaveLength(1);
			expect(visual?.some(step => step.action === DinoAction.SKILL)).toBe(false);
			expect(visual?.slice(-2)).toMatchObject([
				{ action: DinoAction.TEXT, message: 'fight.ending' },
				{ action: DinoAction.FINISH }
			]);
		}
	);

	it('permits the transformation when resurrection has restored life and presence', () => {
		const history: FightStep[] = [
			{ action: 'arrive', fid: owner.id },
			{ action: 'looseHp', fid: owner.id, hp: 100, fx: LifeEffect.Normal },
			{ action: 'death', fighter: owner },
			{ action: 'revive', fighter: owner },
			{ action: 'heal', fighter: owner, hp: 18, fx: LifeEffect.Heal },
			...frutoxReveal()
		];
		const visual = transpileFight([recap()], history, t, true);
		expect(visual?.filter(action => action.action === DinoAction.ADD)).toMatchObject([
			{ fighter: { gfx: 'demo', life: 100 } },
			{ fighter: { gfx: 'frutox', life: 18 } }
		]);
	});

	it('retains old appearances and presents a later cured Dinoz directly from the new receipt', () => {
		const history: FightStep[] = [{ action: 'arrive', fid: owner.id }];
		const beforeCure = transpileFight([recap({ costume: monsterList.FRUTOX_DEFENDER })], history, t, false);
		const afterCure = transpileFight([recap()], history, t, true);
		expect(beforeCure?.[0]).toMatchObject({ action: DinoAction.ADD, fighter: { fid: 1, dino: false, gfx: 'frutox' } });
		expect(afterCure?.[0]).toMatchObject({ action: DinoAction.ADD, fighter: { fid: 1, dino: true, gfx: 'demo' } });
	});

	it.each(['defeat', 'tie', 'timeout'] as const)('does not project a new paired curse in %s', outcome => {
		const history: FightStep[] = [{ action: 'arrive', fid: owner.id }, ...frutoxReveal()];
		const visual = transpileFight([recap()], history, t, false, undefined, undefined, undefined, outcome);
		expect(visual?.filter(action => action.action === DinoAction.ADD)).toHaveLength(1);
		expect(visual?.some(action => action.action === DinoAction.SKILL)).toBe(false);
		expect(visual?.at(-1)).toMatchObject({ action: DinoAction.FINISH });
	});
});

describe('Monster Island fight presentation', () => {
	it.each(Object.entries({ DE, EN, ES, FR }))('renders tie and timeout explicitly in %s', (locale, messages) => {
		const i18n = createI18n({ legacy: false, locale, messages: { [locale]: messages }, missingWarn: false });
		const translate = (key: string) => i18n.global.t(key);
		for (const outcome of ['tie', 'timeout'] as const) {
			const key = `fight.outcome.${outcome}`;
			expect(i18n.global.te(key)).toBe(true);
			const expected = { action: DinoAction.TEXT, message: translate(key) };
			const animation = transpileFight([], [], translate, false, undefined, undefined, undefined, outcome);
			expect(animation?.at(-2)).toEqual(expected);
			expect(animation?.at(-1)).toMatchObject({ action: DinoAction.FINISH });
		}
		expect(translate('fight.outcome.tie')).not.toBe(translate('fight.outcome.timeout'));
		expect(translate('fight.outcome.legacy')).not.toBe(translate('fight.lose'));
	});

	it('continues the cartela after regeneration of a withdrawn fighter, without altering the receipt', () => {
		const history: FightStep[] = [
			{ action: 'arrive', fid: owner.id },
			{ action: 'arrive', fid: caught.id },
			{ action: 'heal', fighter: owner, hp: 2, fx: LifeEffect.Heal },
			{ action: 'leave', fighter: owner },
			{ action: 'heal', fighter: owner, hp: 1, fx: LifeEffect.Heal },
			{ action: 'heal', fighter: owner, hp: 0, fx: LifeEffect.Heal },
			{ action: 'heal', fighter: caught, hp: 3, fx: LifeEffect.Heal },
			{ action: 'fightText', text: { type: 'message', text: 'fight.testEnding' } }
		];
		const original = structuredClone(history);
		const animation = transpileFight([recap(), recap({ id: caught.id })], history, t, false);
		expect(
			animation
				?.filter(step => step.action !== DinoAction.ENERGY && step.action !== DinoAction.MAXENERGY)
				.map(step => step.action)
		).toEqual([
			DinoAction.ADD,
			DinoAction.ADD,
			DinoAction.REGEN,
			DinoAction.ESCAPE,
			DinoAction.REGEN,
			DinoAction.TEXT,
			DinoAction.FINISH
		]);
		expect(animation?.filter(step => step.action === DinoAction.REGEN)).toMatchObject([
			{ fid: owner.id, amount: 2 },
			{ fid: caught.id, amount: 3 }
		]);
		expect(animation?.at(-2)).toEqual({ action: DinoAction.TEXT, message: 'fight.testEnding' });
		expect(history).toEqual(original);
	});

	it('keeps visual regeneration for revival and for a withdrawn fighter explicitly added again', () => {
		const history: FightStep[] = [
			{ action: 'arrive', fid: owner.id },
			{ action: 'death', fighter: owner },
			{ action: 'revive', fighter: owner },
			{ action: 'heal', fighter: owner, hp: 15, fx: LifeEffect.Heal },
			{ action: 'leave', fighter: owner },
			{ action: 'arrive', fid: owner.id },
			{ action: 'heal', fighter: owner, hp: 2, fx: LifeEffect.Heal }
		];
		const animation = transpileFight([recap()], history, t, false);
		expect(animation?.filter(step => step.action === DinoAction.REGEN)).toMatchObject([
			{ fid: owner.id, amount: 0 },
			{ fid: owner.id, amount: 15 },
			{ fid: owner.id, amount: 2 }
		]);
		expect(animation?.map(step => step.action)).toContain(DinoAction.DEAD);
	});

	it('preserves historical replay timing and the original victory cartela', () => {
		const old = transpileFight([], [], t, false);
		expect(old?.some(step => step.action === DinoAction.TEXT)).toBe(false);
		const win = transpileFight([], [], t, true, undefined, { text: 'fight.testVictory' }, undefined, 'victory');
		expect(win?.at(-2)).toEqual({ action: DinoAction.TEXT, message: 'fight.testVictory' });
		expect(win?.at(-1)).toMatchObject({ action: DinoAction.FINISH });
	});

	it.each([
		['frking', '', 'frking'],
		['frutox', '', 'frutox'],
		['muking', undefined, 'muking'],
		['mugard', '', 'mugard'],
		['veginf', '', 'mugard'],
		['singm2', 'singm2', 'singmu'],
		['cuzbos', 'singmu', 'singmu'],
		['minimo', '', 'mosqui'],
		['minim2', 'minimo', 'mosqui'],
		['mosqui', '', 'mosqui'],
		['mantoo', '', 'mantoo'],
		['goupignon', 'goupi', 'goupi'],
		['pira', '', 'pira']
	])('uses the authorized animation for %s with legacy display %s', (name, display, expected) => {
		const fighter = recap({ name, display, type: FighterType.MONSTER });
		expect(resolveFighterDisplay(fighter)).toBe(expected);
		expect(transpileFight([fighter], [{ action: 'arrive', fid: fighter.id }], t, false)).toContainEqual(
			expect.objectContaining({ action: DinoAction.ADD, fighter: expect.objectContaining({ gfx: expected }) })
		);
	});

	it.each([50, 100, 200, 300, 500, 1000, 2500])(
		'uses %i max HP regardless of current HP or side and keeps the independent Demyom size',
		maxHp => {
			for (const attacker of [false, true]) {
				expect(resolveFighterSize(recap({ maxHp, startingHp: maxHp, attacker }))).toBe(maxHp / 100);
				expect(resolveFighterSize(recap({ maxHp, startingHp: 1, attacker }))).toBe(maxHp / 100);
			}
			expect(resolveFighterSize(recap({ name: 'cuzbos', type: FighterType.BOSS, maxHp: 300, size: 500 }))).toBe(5);
		}
	);

	it.each(['minimo', 'minim2'])('uses the original half-size input for %s', name => {
		expect(resolveFighterSize(recap({ name, type: FighterType.MONSTER, maxHp: 10 }))).toBe(0.5);
	});

	it.each([
		[Skill.BOULE_DE_FEU, SkillVisualEffect.FIREBALL, undefined],
		[Skill.LANCEUR_DE_GLAND, SkillVisualEffect.PROJECTILE, 'gland'],
		[Skill.AIGUILLON, SkillVisualEffect.PROJECTILE, 'aiguillon']
	])('renders skill %s with its historical projectile, retaining the target and damage', (skill, effect, fx) => {
		const defender = { ...caught, attacker: false };
		const steps: FightStep[] = [
			{
				action: 'prepare',
				dinozList: [{ fid: owner.id, statusList: [] }],
				monsterList: [{ fid: defender.id, statusList: [] }]
			},
			{ action: 'addStatus', fighter: defender, status: FightStatus.SHIELDED },
			{ action: 'skillActivate', fid: owner.id, skill, targets: [{ tid: defender.id, damages: 12 }] },
			{ action: 'removeStatus', fighter: defender, status: FightStatus.SHIELDED }
		];
		const playback = transpileFight([recap(owner), recap(defender)], steps, t, true);
		expect(
			playback?.filter(step => [DinoAction.STATUS, DinoAction.NOSTATUS, DinoAction.SKILL].includes(step.action))
		).toEqual([
			{ action: DinoAction.STATUS, fid: defender.id, status: StatusEffect.Shield },
			{
				action: DinoAction.SKILL,
				skill: effect,
				details: expect.objectContaining({ fid: owner.id, fx, targets: [{ id: defender.id, life: 12 }] })
			},
			{ action: DinoAction.NOSTATUS, fid: defender.id, status: StatusEffect.Shield }
		]);
	});

	it.each(Object.entries({ DE, EN, ES, FR }))('resolves monster and capture labels in %s', (locale, messages) => {
		const i18n = createI18n({ legacy: false, locale, messages: { [locale]: messages }, missingWarn: false });
		const translate = (key: string) => i18n.global.t(key);
		for (const key of keys) {
			expect(i18n.global.te(`fight.monster.${key}`)).toBe(true);
			expect(resolveMonsterName(key, translate)).toBe(translate(`fight.monster.${key}`));
		}
		expect(resolveMonsterName('unknown-fixture', translate)).toBe(messages.fight.monster.unknown);
		expect(i18n.global.te('fight.step.capture')).toBe(true);
		expect(i18n.global.te('npc.monislWar.grotoxStart')).toBe(true);
	});

	it.each([false, true])('plays capture from the capturer for a legacy receipt = %s', legacy => {
		const steps: FightStep[] = [
			{
				action: 'prepare',
				dinozList: [{ fid: owner.id, statusList: [] }],
				monsterList: [{ fid: caught.id, statusList: [] }]
			},
			{ action: 'skillAnnounce', fid: owner.id, skill: Skill.CATCH },
			{ action: 'hypnotize', fighter: legacy ? caught : owner, target: caught }
		];
		const replay = transpileFight(
			[recap(owner), recap({ ...caught, attacker: legacy, display: 'goupi' })],
			steps,
			t,
			true
		);
		expect(replay).toContainEqual(
			expect.objectContaining({
				action: DinoAction.ADD,
				fighter: expect.objectContaining({ fid: caught.id, side: false })
			})
		);
		expect(replay).toContainEqual({
			action: DinoAction.SKILL,
			skill: SkillVisualEffect.HYPNOSE,
			details: { fid: owner.id, targets: [{ id: caught.id }] }
		});
	});
});
