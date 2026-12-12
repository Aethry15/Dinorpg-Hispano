import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { describe, expect, it } from 'vitest';

import { MONSTER_FIGHT_RULES } from '../../src/utils/fight/fight.mapper.js';
import { runSyntheticProfileFight } from '../../tools/sim/combatMetrics.js';
import { executeS3Campaign } from '../../tools/sim/cuzcusCampaign.js';
import {
	assertNoSeedCollisions,
	createS3CampaignConfig,
	getS3ExperimentHash,
	materializeComposition,
	planS3Fights
} from '../../tools/sim/cuzcusExperiment.js';
import { exportS3Campaign } from '../../tools/sim/cuzcusExport.js';
import {
	aggregateS3Campaign,
	compositeCombatantId,
	fightRecordProjection,
	nearestRank,
	summarizeNumbers,
	wilson95
} from '../../tools/sim/cuzcusStatistics.js';
import { parseS3CliArgs } from '../../tools/sim/s3.cli.js';
import { generateSyntheticProfiles } from '../../tools/sim/syntheticProfiles.js';

describe('Cuzcús S3 experiment configuration', () => {
	it('declares eleven explicit compositions and preserves the global boss fiche', () => {
		const before = JSON.stringify(bossList[Boss.DEMYOM_DEFENDER]);
		const demyom = materializeComposition('C6');
		expect(demyom).toHaveLength(1);
		expect(demyom[0]?.level).toBe(30);
		expect(demyom[0]?.hp).toBe(100);
		expect(demyom[0]?.skills).toEqual(bossList[Boss.DEMYOM_DEFENDER].skills);
		expect(JSON.stringify(bossList[Boss.DEMYOM_DEFENDER])).toBe(before);
		expect(new Set(planS3Fights(createS3CampaignConfig()).map(fight => fight.compositionId)).size).toBe(11);
	});

	it('uses verified base fiches for the experimental C7-C11 values', () => {
		const effective = (id: string) => materializeComposition(id)[0];
		expect([effective('C7')?.level, effective('C7')?.hp]).toEqual([monsterList[Monster.MOUKTIZ].level, 30]);
		expect([effective('C8')?.level, effective('C8')?.hp]).toEqual([monsterList[Monster.MINIMOUK].level, 30]);
		expect([effective('C9')?.level, effective('C9')?.hp]).toEqual([monsterList[Monster.MINIMOUK].level, 50]);
		expect([effective('C10')?.level, effective('C10')?.hp]).toEqual([monsterList[Monster.MANTOOZE].level, 50]);
		expect([effective('C11')?.level, effective('C11')?.hp]).toEqual([monsterList[Monster.FRUKOPTER].level, 70]);
	});

	it('keeps experiment hash and prior seeds independent from selection and sample expansion', () => {
		const hash = getS3ExperimentHash();
		const one = createS3CampaignConfig({ profiles: ['P1'], compositions: ['C6'], seedsPerCombination: 2 });
		const expanded = createS3CampaignConfig({ profiles: ['P1'], compositions: ['C6'], seedsPerCombination: 5 });
		const reordered = createS3CampaignConfig({ profiles: ['P1', 'P2'], compositions: ['C6', 'C7'] });
		expect(one.experimentHash).toBe(hash);
		expect(expanded.experimentHash).toBe(hash);
		expect(reordered.experimentHash).toBe(hash);
		expect(one.fightRules).toEqual({ kind: 'monster', ...MONSTER_FIGHT_RULES });
		expect(planS3Fights(one).map(fight => fight.seed)).toEqual(
			planS3Fights(expanded)
				.slice(0, 2)
				.map(fight => fight.seed)
		);
		expect(planS3Fights(one).map(fight => fight.fightId)).toEqual(
			planS3Fights(expanded)
				.slice(0, 2)
				.map(fight => fight.fightId)
		);
		const isolated = planS3Fights(
			createS3CampaignConfig({ profiles: ['P1'], compositions: ['C6'], seedsPerCombination: 1 })
		);
		const fullMatrix = planS3Fights(createS3CampaignConfig({ seedsPerCombination: 1 }));
		expect(isolated[0]?.seed).toBe(
			fullMatrix.find(fight => fight.profileId === 'P1' && fight.compositionId === 'C6')?.seed
		);
	});

	it('rejects invalid selections, excessive S3a sample sizes, and numeric seed collisions', () => {
		expect(() => createS3CampaignConfig({ profiles: ['P99' as never] })).toThrow(/Unknown profile/);
		expect(() => parseS3CliArgs(['--seeds', '6'])).toThrow(/at most 5/);
		expect(() => parseS3CliArgs(['--wat'])).toThrow(/Unknown argument/);
		const plan = planS3Fights(
			createS3CampaignConfig({ profiles: ['P1'], compositions: ['C6'], seedsPerCombination: 2 })
		);
		assertNoSeedCollisions(plan);
		expect(() => assertNoSeedCollisions(plan.map(fight => ({ ...fight, seedNumeric: 7 })))).toThrow(/collision/);
	});
});

describe('Cuzcús S3 statistical summaries', () => {
	it('uses nearest-rank percentiles and sample standard deviation', () => {
		const summary = summarizeNumbers([1, 2, 3, 4, 5]);
		expect(summary.mean).toBe(3);
		expect(summary.median).toBe(3);
		expect(summary.sampleStandardDeviation).toBeCloseTo(Math.sqrt(2.5));
		expect(summary.p90).toBe(5);
		expect(nearestRank([1, 2, 3, 4, 5], 0.4)).toBe(2);
		expect(summarizeNumbers([])).toMatchObject({ count: 0, mean: null, sampleStandardDeviation: null, p95: null });
		expect(summarizeNumbers([4]).sampleStandardDeviation).toBeNull();
		expect(() => nearestRank([1], 0)).toThrow();
	});

	it('calculates Wilson intervals for empty, zero, full, intermediate, and small samples', () => {
		expect(wilson95(0, 0)).toMatchObject({ rate: null, lower95: null, upper95: null });
		expect(wilson95(0, 5).lower95).toBe(0);
		expect(wilson95(5, 5).upper95).toBe(1);
		const middle = wilson95(5, 10);
		expect(middle.rate).toBe(0.5);
		expect(middle.lower95).toBeLessThan(0.5);
		expect(middle.upper95).toBeGreaterThan(0.5);
		expect(wilson95(1, 1).lower95).toBeGreaterThan(0);
		expect(compositeCombatantId('fight-abc', 10)).toBe('fight-abc:10');
	});

	it('separates four valid motor outcomes from execution errors and uses the required denominators', () => {
		const profile = generateSyntheticProfiles().find(item => item.id === 'P1')!;
		const config = createS3CampaignConfig({ profiles: ['P1'], compositions: ['C8'], seedsPerCombination: 5 });
		const planned = planS3Fights(config);
		const outcomes = ['AttackerWin', 'DefenderWin', 'Tie', 'Timeout'] as const;
		const results = planned.slice(0, 4).map((fight, index) => {
			const actual = runSyntheticProfileFight(profile, [Monster.MINIMOUK], fight.seed);
			return {
				...fight,
				metrics: { ...actual.metrics, deterministic: { ...actual.metrics.deterministic, outcome: outcomes[index]! } }
			};
		});
		const failure = { ...planned[4]!, errorName: 'Error', errorMessage: 'fixture failure' };
		const summary = aggregateS3Campaign({ planned, results, failures: [failure], completed: false });
		const combination = summary.combinations[0]!;
		expect(combination).toMatchObject({
			planned: 5,
			attempted: 5,
			completed: 4,
			attackerWins: 1,
			defenderWins: 1,
			ties: 1,
			engineTimeouts: 1,
			executionErrors: 1,
			notExecuted: 0
		});
		expect(combination.attackerWinRateAllValid).toMatchObject({ successes: 1, denominator: 4, rate: 0.25 });
		expect(combination.attackerWinRateDecisiveOnly).toMatchObject({ successes: 1, denominator: 2, rate: 0.5 });
		expect(summary.completed).toBe(false);
		expect(() =>
			aggregateS3Campaign({ planned, results: [...results, results[0]!], failures: [], completed: false })
		).toThrow(/multiple outcomes/);
	});
});

describe('Cuzcús S3 real engine determinism', () => {
	it('produces equivalent A-B-A campaigns with fresh combat instances', () => {
		const a = createS3CampaignConfig({ profiles: ['P1'], compositions: ['C6'], seedsPerCombination: 1, maxCombats: 1 });
		const b = createS3CampaignConfig({ profiles: ['P2'], compositions: ['C7'], seedsPerCombination: 1, maxCombats: 1 });
		const firstA = executeS3Campaign({ config: a });
		const middleB = executeS3Campaign({ config: b });
		const secondA = executeS3Campaign({ config: a });
		const reverseB = executeS3Campaign({ config: b });
		const reverseA = executeS3Campaign({ config: a });
		expect(middleB.results).toHaveLength(1);
		expect(fightRecordProjection(firstA.results[0]!)).toEqual(fightRecordProjection(secondA.results[0]!));
		expect(fightRecordProjection(middleB.results[0]!)).toEqual(fightRecordProjection(reverseB.results[0]!));
		expect(fightRecordProjection(firstA.results[0]!)).toEqual(fightRecordProjection(reverseA.results[0]!));
		expect(firstA.results[0]?.metrics.performance.executionDurationMs).not.toBe(
			secondA.results[0]?.metrics.performance.executionDurationMs
		);
		const durationChanged = {
			...firstA.results[0]!,
			metrics: {
				...firstA.results[0]!.metrics,
				performance: { executionDurationMs: (firstA.results[0]!.metrics.performance.executionDurationMs ?? 0) + 1_000 }
			}
		};
		expect(fightRecordProjection(firstA.results[0]!)).toEqual(fightRecordProjection(durationChanged));
	});

	it('does not mutate the cached S1 profile or global fiches', () => {
		const profileBefore = JSON.stringify(generateSyntheticProfiles());
		const ficheBefore = JSON.stringify(monsterList[Monster.MINIMOUK]);
		executeS3Campaign({
			config: createS3CampaignConfig({ profiles: ['P1'], compositions: ['C9'], seedsPerCombination: 1, maxCombats: 1 })
		});
		expect(JSON.stringify(generateSyntheticProfiles())).toBe(profileBefore);
		expect(JSON.stringify(monsterList[Monster.MINIMOUK])).toBe(ficheBefore);
	});
});

describe('Cuzcús S3 exports', () => {
	it('writes parseable versioned outputs outside the repository and refuses a campaign-name collision', async () => {
		const config = createS3CampaignConfig({
			profiles: ['P1'],
			compositions: ['C6'],
			seedsPerCombination: 1,
			maxCombats: 1
		});
		const run = executeS3Campaign({ config });
		const base = await mkdtemp(join(tmpdir(), 'dinorpg-s3-unit-test-'));
		const fixedDate = new Date('2026-12-01T12:00:00.000Z');
		try {
			const exported = await exportS3Campaign(run, base, fixedDate);
			const files = await readdir(exported.outputDirectory);
			expect(files.sort()).toEqual([
				'meta.json',
				'problem-seeds.json',
				'report.md',
				'results.jsonl',
				'summary.csv',
				'summary.json'
			]);
			const metadata = JSON.parse(await readFile(join(exported.outputDirectory, 'meta.json'), 'utf8')) as {
				campaignComplete: boolean;
				sourceHashes: Record<string, string | null>;
			};
			const summary = JSON.parse(await readFile(join(exported.outputDirectory, 'summary.json'), 'utf8')) as {
				combinations: unknown[];
			};
			const resultLine = (await readFile(join(exported.outputDirectory, 'results.jsonl'), 'utf8')).trim();
			expect(metadata.campaignComplete).toBe(true);
			expect(metadata.sourceHashes['app/server/tools/sim/combatMetrics.ts']).toMatch(/^[a-f0-9]{64}$/);
			expect(summary.combinations).toHaveLength(1);
			expect(JSON.parse(resultLine)).toMatchObject({ identity: { fightId: run.results[0]?.fightId } });
			expect(await readFile(join(exported.outputDirectory, 'summary.csv'), 'utf8')).toContain(
				'attackerWinRateAllValidDenominator'
			);
			await expect(exportS3Campaign(run, base, fixedDate)).rejects.toThrow();
		} finally {
			await rm(base, { recursive: true, force: true });
		}
	});
});
