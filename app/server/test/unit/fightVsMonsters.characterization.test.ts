import { spawnSync } from 'node:child_process';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it } from 'vitest';

import { calculateFightVsMonsters as calculateFightFromService } from '../../src/Fight/Service/fight.service.js';
import { calculateFightVsMonsters } from '../../src/utils/fight/calculateFightVsMonsters.js';
import type { DinozToGetFighter } from '../../src/utils/fight/fight.mapper.js';

const place = PlaceEnum.PORT_MONSTRUEUX;

function createDinoz(
	id: number,
	options: {
		level?: number;
		life?: number;
		maxLife?: number;
		skills?: Skill[];
		status?: DinozStatusId[];
		items?: Item[];
	} = {}
): DinozToGetFighter {
	const level = options.level ?? 20;
	const life = options.life ?? 100;
	return {
		id,
		userId: 'characterization-user',
		name: `Synthetic Dinoz ${id}`,
		level,
		life,
		maxLife: options.maxLife ?? 100,
		nbrUpFire: 3,
		nbrUpWood: 2,
		nbrUpWater: 2,
		nbrUpLightning: 2,
		nbrUpAir: 2,
		display: 'st00000000000000',
		items: (options.items ?? []).map(itemId => ({ itemId })),
		skills: (options.skills ?? []).map(skillId => ({ skillId })),
		status: (options.status ?? []).map(statusId => ({ statusId })),
		catches: []
	};
}

type CharacterizationCase = {
	name: string;
	seed: string;
	team: () => DinozToGetFighter[];
	monsters: () => MonsterFiche[];
	user: { id: string; cooker: boolean };
	allies?: () => MonsterFiche[];
};

const cases: readonly CharacterizationCase[] = [
	{
		name: 'solo-victory-ordinary-monster',
		seed: 's0a-solo-victory-001',
		team: () => [createDinoz(101, { level: 20 })],
		monsters: () => [{ ...monsterList[Monster.GOUPIGNON], hp: 10, level: 2 }],
		user: { id: 'characterization-user', cooker: false }
	},
	{
		name: 'group-against-multiple-ordinary-monsters',
		seed: 's0a-group-multiple-002',
		team: () => [createDinoz(201), createDinoz(202), createDinoz(203)],
		monsters: () => [Monster.GOUPIGNON, Monster.WOLF, Monster.PIRA].map(id => ({ ...monsterList[id] })),
		user: { id: 'characterization-user', cooker: false }
	},
	{
		name: 'defeat-low-life-dinoz',
		seed: 's0a-defeat-003',
		team: () => [createDinoz(301, { level: 1, life: 1, maxLife: 1 })],
		monsters: () => [Monster.MANTOOZE, Monster.MANTOOZE, Monster.FRUKOPTER].map(id => ({ ...monsterList[id] })),
		user: { id: 'characterization-user', cooker: false }
	},
	{
		name: 'active-dinoz-skills-and-combat-statuses',
		seed: 's0a-skills-status-004',
		team: () => [
			createDinoz(401, {
				level: 30,
				skills: [Skill.BOULE_DE_FEU, Skill.FURIE, Skill.PERCEPTION],
				status: [DinozStatusId.FIRE_CHARM, DinozStatusId.CURSED]
			}),
			createDinoz(402, { level: 25, skills: [Skill.SOURCE_DE_VIE, Skill.ESQUIVE] })
		],
		monsters: () => [Monster.GOUPIGNON, Monster.WOLF].map(id => ({ ...monsterList[id] })),
		user: { id: 'characterization-user', cooker: true }
	},
	{
		name: 'mouktiz-with-minimouk-summon-opportunity',
		seed: 's0a-mouktiz-summon-005',
		team: () => [createDinoz(501, { level: 20 }), createDinoz(502, { level: 20 })],
		monsters: () => [{ ...monsterList[Monster.MOUKTIZ] }],
		user: { id: 'characterization-user', cooker: false }
	},
	{
		name: 'ordinary-and-invoked-minimouk-fighters',
		seed: 's0a-minimouk-pair-006',
		team: () => [createDinoz(601), createDinoz(602)],
		monsters: () => [Monster.MINIMOUK, Monster.MINIMOUK_2].map(id => ({ ...monsterList[id] })),
		user: { id: 'characterization-user', cooker: true },
		allies: () => [{ ...monsterList[Monster.GOUPIGNON] }]
	},
	{
		name: 'mantooze-heal-and-last-breath-opportunity',
		seed: 's0a-mantooze-skills-007',
		team: () => [createDinoz(701, { level: 25 }), createDinoz(702, { level: 25 })],
		monsters: () => [Monster.MANTOOZE, Monster.MANTOOZE].map(id => ({ ...monsterList[id] })),
		user: { id: 'characterization-user', cooker: false }
	},
	{
		name: 'frukoptere-flight-opportunity',
		seed: 's0a-frukoptere-flight-008',
		team: () => [createDinoz(801, { level: 30 }), createDinoz(802, { level: 30 })],
		monsters: () => [{ ...monsterList[Monster.FRUKOPTER] }],
		user: { id: 'characterization-user', cooker: false }
	}
];

describe.each(cases)('fight calculation characterization: $name', testCase => {
	it('matches the pre-extraction FightProcessResult reference', () => {
		const result = calculateFightVsMonsters(
			testCase.team(),
			testCase.user,
			place,
			testCase.monsters(),
			testCase.seed,
			testCase.allies?.(),
			{ timeout: 1000 }
		);

		expect(result.seed).toBe(testCase.seed);
		expect(result).toMatchSnapshot();
	});
});

describe('fight calculation characterization fixtures', () => {
	it('includes fixed-seed wins and a defeat in the baseline cases', () => {
		const wins = cases.slice(0, 2).map(
			testCase =>
				calculateFightVsMonsters(
					testCase.team(),
					testCase.user,
					place,
					testCase.monsters(),
					testCase.seed,
					testCase.allies?.(),
					{
						timeout: 1000
					}
				).outcome
		);
		const defeat = calculateFightVsMonsters(
			cases[2].team(),
			cases[2].user,
			place,
			cases[2].monsters(),
			cases[2].seed,
			undefined,
			{ timeout: 1000 }
		).outcome;

		expect(wins).toEqual([FightOutcome.AttackerWin, FightOutcome.AttackerWin]);
		expect(defeat).toBe(FightOutcome.DefenderWin);
	});

	it('is deterministic and has no cross-call RNG contamination (A-B-A)', () => {
		const [scenarioA, scenarioB] = cases;
		const run = (testCase: (typeof cases)[number]) =>
			calculateFightVsMonsters(
				testCase.team(),
				testCase.user,
				place,
				testCase.monsters(),
				testCase.seed,
				testCase.allies?.(),
				{ timeout: 1000 }
			);

		const firstA = run(scenarioA);
		run(scenarioB);
		const secondA = run(scenarioA);

		expect(secondA).toEqual(firstA);
	});

	it('uses the supplied seed to produce the corresponding deterministic fight', () => {
		const testCase = cases[0];
		const first = calculateFightVsMonsters(testCase.team(), testCase.user, place, testCase.monsters(), testCase.seed);
		const second = calculateFightVsMonsters(
			testCase.team(),
			testCase.user,
			place,
			testCase.monsters(),
			's0a-different-seed'
		);

		expect(first.seed).toBe(testCase.seed);
		expect(second.seed).toBe('s0a-different-seed');
		expect(second.steps).not.toEqual(first.steps);
	});

	it('matches the shared deterministic calculation through the gameplay service with MONISL disabled', () => {
		const baseline = cases[0]!;
		const fromService = calculateFightFromService(
			baseline.team(),
			baseline.user,
			place,
			baseline.monsters(),
			baseline.seed
		);
		const fromEngine = calculateFightVsMonsters(
			baseline.team(),
			baseline.user,
			place,
			baseline.monsters(),
			baseline.seed
		);
		expect(fromService).toEqual(fromEngine);
	});

	it('runs a real seeded fight in a child process without DATABASE_URL', () => {
		const script = `
			import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
			import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
			import { calculateFightVsMonsters } from './src/utils/fight/calculateFightVsMonsters.ts';
			const team = [{
				id: 1, userId: 'offline-user', name: 'Offline Dinoz', level: 20, life: 100, maxLife: 100,
				nbrUpFire: 2, nbrUpWood: 2, nbrUpWater: 2, nbrUpLightning: 2, nbrUpAir: 2,
				display: 'st00000000000000', items: [], skills: [], status: [], catches: []
			}];
			const result = calculateFightVsMonsters(
				team,
				{ id: 'offline-user', cooker: false },
				PlaceEnum.PORT_MONSTRUEUX,
				[{ ...monsterList[Monster.GOUPIGNON], hp: 1, level: 1 }],
				's0a-offline-child-seed'
			);
			console.log(JSON.stringify({ seed: result.seed, outcome: result.outcome, steps: result.steps.length }));
		`;
		const childEnv = { ...process.env };
		delete childEnv.DATABASE_URL;
		const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', script], {
			cwd: process.cwd(),
			encoding: 'utf8',
			env: childEnv
		});

		expect(child.error).toBeUndefined();
		expect(child.status, child.stderr).toBe(0);
		expect(JSON.parse(child.stdout)).toMatchObject({ seed: 's0a-offline-child-seed' });
	});
});
