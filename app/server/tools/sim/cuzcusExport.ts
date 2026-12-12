import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { S3CampaignRun } from './cuzcusCampaign.js';
import { getCompositionDefinition, getCompositionFingerprint, getSyntheticProfileMap } from './cuzcusExperiment.js';
import { aggregateS3Campaign, fightRecordProjection } from './cuzcusStatistics.js';

export const S3_DEFAULT_OUTPUT_DIRECTORY = resolve(process.cwd(), '../../../DinoRPG-Hispano-simulations');

const sourceRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const repoRoot = (): string => {
	if (!existsSync(join(sourceRoot, 'pnpm-workspace.yaml'))) {
		throw new Error('Cannot locate the simulation source workspace');
	}
	return resolve(sourceRoot);
};

const gitSnapshot = (root: string) => {
	const run = (args: string[]) => {
		try {
			return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		} catch {
			return null;
		}
	};
	const status = run(['status', '--porcelain']);
	return {
		branch: run(['branch', '--show-current']),
		commit: run(['rev-parse', 'HEAD']),
		clean: status === '',
		status
	};
};

const sourceFiles = [
	'app/server/tools/sim/cuzcusExperiment.ts',
	'app/server/tools/sim/cuzcusCampaign.ts',
	'app/server/tools/sim/cuzcusStatistics.ts',
	'app/server/tools/sim/cuzcusExport.ts',
	'app/server/tools/sim/s3.cli.ts',
	'app/server/tools/sim/combatMetrics.ts',
	'app/server/tools/sim/syntheticProfiles.ts',
	'app/server/src/utils/fight/calculateFightVsMonsters.ts',
	'app/server/src/utils/fight/fight.mapper.ts',
	'app/server/src/utils/fight/getFighters.ts',
	'app/server/src/utils/fight/generateFight.ts',
	'app/server/src/utils/fight/fightMethods.ts',
	'app/server/src/utils/fight/weightedRandom.ts',
	'app/server/src/utils/prng.ts',
	'packages/core/src/models/monster/bossList.ts',
	'packages/core/src/models/monster/monsterList.ts',
	'packages/core/src/models/skills/skillList.ts',
	'packages/core/src/models/fight/fighterType.ts'
] as const;

const sourceHashes = async (root: string): Promise<Record<string, string | null>> => {
	const output: Record<string, string | null> = {};
	for (const file of sourceFiles) {
		try {
			const contents = await readFile(join(root, file));
			output[file] = createHash('sha256').update(contents).digest('hex');
		} catch {
			output[file] = null;
		}
	}
	return output;
};

const csvCell = (value: unknown): string => {
	if (value === null || value === undefined) return '';
	const text = typeof value === 'number' ? (Number.isFinite(value) ? String(value) : '') : String(value);
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const summaryCsv = (summary: ReturnType<typeof aggregateS3Campaign>): string => {
	const headers = [
		'profileId',
		'profileFingerprint',
		'compositionId',
		'compositionFingerprint',
		'planned',
		'attempted',
		'completed',
		'attackerWins',
		'defenderWins',
		'ties',
		'engineTimeouts',
		'executionErrors',
		'notExecuted',
		'campaignComplete',
		'attackerWinRateAllValid',
		'attackerWinRateAllValidLower95',
		'attackerWinRateAllValidUpper95',
		'attackerWinRateAllValidDenominator',
		'attackerWinRateDecisiveOnly',
		'attackerWinRateDecisiveDenominator',
		'turnMean',
		'turnMedian',
		'turnP95',
		'stepMean',
		'stepP95',
		'dinozEffectiveDamageMean',
		'dinozNetHpLossMean',
		'dinozEffectiveHealMeanProvisional',
		'directHitDamageAttackMean',
		'directHitDamageDefenseMean',
		'unattributedHpLossMean',
		'mouktizInvocationsMean',
		'mantoozeResurrectionsMean',
		'executionDurationMsMean'
	];
	const rows = summary.combinations.map(row => [
		row.profileId,
		row.profileFingerprint,
		row.compositionId,
		row.compositionFingerprint,
		row.planned,
		row.attempted,
		row.completed,
		row.attackerWins,
		row.defenderWins,
		row.ties,
		row.engineTimeouts,
		row.executionErrors,
		row.notExecuted,
		row.campaignComplete,
		row.attackerWinRateAllValid.rate,
		row.attackerWinRateAllValid.lower95,
		row.attackerWinRateAllValid.upper95,
		row.attackerWinRateAllValid.denominator,
		row.attackerWinRateDecisiveOnly.rate,
		row.attackerWinRateDecisiveOnly.denominator,
		row.metrics.turnCount.mean,
		row.metrics.turnCount.median,
		row.metrics.turnCount.p95,
		row.metrics.stepCount.mean,
		row.metrics.stepCount.p95,
		row.metrics.dinozEffectiveDamageReceived.mean,
		row.metrics.dinozNetHpLoss.mean,
		row.metrics.dinozEffectiveHpHealed.mean,
		row.metrics.directHitHpDamageByAttackSide.mean,
		row.metrics.directHitHpDamageByDefenseSide.mean,
		row.metrics.unattributedHpLoss.mean,
		row.metrics.mouktizInvocations.mean,
		row.metrics.mantoozeResurrections.mean,
		row.metrics.executionDurationMs.mean
	]);
	return [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
};

const assertJsonSafe = (value: unknown, path = '$'): void => {
	if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`Non-finite JSON number at ${path}.`);
	if (Array.isArray(value)) value.forEach((item, index) => assertJsonSafe(item, `${path}[${index}]`));
	else if (value && typeof value === 'object')
		for (const [key, item] of Object.entries(value)) assertJsonSafe(item, `${path}.${key}`);
};

export const exportS3Campaign = async (
	run: S3CampaignRun,
	requestedDirectory = S3_DEFAULT_OUTPUT_DIRECTORY,
	createdAt = new Date()
) => {
	const root = repoRoot();
	const base = resolve(requestedDirectory);
	const rel = relative(root, base);
	if (rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))) {
		throw new Error(`Simulation exports must be outside the repository: ${base}`);
	}
	await mkdir(base, { recursive: true });
	const timeTag = createdAt.toISOString().replaceAll(':', '-').replaceAll('.', '-');
	const outputDirectory = join(base, `${timeTag}-${run.config.campaignId}`);
	await mkdir(outputDirectory, { recursive: false });

	const records = run.results.map(record => ({
		...(fightRecordProjection(record) as Record<string, unknown>),
		metrics: record.metrics
	}));
	const summary = run.summary;
	assertJsonSafe({ records, summary, failures: run.failures });
	const timeoutOrLong = run.results.filter(
		record =>
			record.metrics.deterministic.outcome === 'Timeout' ||
			(record.metrics.performance.executionDurationMs ?? 0) > 5_000
	);
	const problems = {
		formatVersion: 's3a-problem-seeds-v1',
		criteria: { engineTimeout: true, exceptionallyLongFightMs: 5_000, defeatedResultsAreNotProblems: true },
		failures: run.failures,
		timeoutsAndLongFights: timeoutOrLong.map(record => ({
			fightId: record.fightId,
			profileId: record.profileId,
			compositionId: record.compositionId,
			seedIndex: record.seedIndex,
			seed: record.seed,
			seedNumeric: record.seedNumeric,
			outcome: record.metrics.deterministic.outcome,
			executionDurationMs: record.metrics.performance.executionDurationMs
		}))
	};
	const profileMap = getSyntheticProfileMap();
	const compositionInfo = run.config.compositions.map(id => {
		const definition = getCompositionDefinition(id);
		return { id, definition, fingerprint: getCompositionFingerprint(id) };
	});
	const git = gitSnapshot(root);
	const meta = {
		formatVersion: run.config.formatVersion,
		campaignId: run.config.campaignId,
		createdAt: createdAt.toISOString(),
		nodeVersion: process.version,
		platform: process.platform,
		architecture: process.arch,
		repository: git,
		sourceHashes: await sourceHashes(root),
		configuration: run.config,
		profileFingerprints: Object.fromEntries(
			run.config.profiles.map(id => [id, profileMap.get(id)?.fingerprint ?? null])
		),
		compositions: compositionInfo,
		planned: run.planned.length,
		attempted: run.results.length + run.failures.length,
		validResults: run.results.length,
		failures: run.failures.length,
		campaignComplete: run.completed,
		stopReason: run.stopReason,
		durationMs: run.durationMs,
		limitations: [
			'Initial profiles are experimental archetypes, not a representative sample of the player population.',
			'Five seeds per combination are validation only and do not establish balance.',
			'S2 healing estimates may be provisional for initially injured combatants such as X3.',
			'Flight anti-air potential and observed hits do not establish causal skill attribution.',
			'Combatant numeric IDs are local to a fight; use fightId plus combatant ID.'
		]
	};
	const lines = [
		`# Cuzcús simulation ${run.config.campaignId}`,
		'',
		`- Status: ${run.completed ? 'complete' : `partial (${run.stopReason})`}`,
		`- Experiment hash: \`${run.config.experimentHash}\``,
		`- Profiles: ${run.config.profiles.join(', ')}`,
		`- Compositions: ${run.config.compositions.join(', ')}`,
		`- Planned / attempted / valid / errors: ${run.planned.length} / ${run.results.length + run.failures.length} / ${run.results.length} / ${run.failures.length}`,
		`- Wall execution duration: ${run.durationMs.toFixed(1)} ms`,
		'',
		'## Per-combination descriptive results',
		'',
		'Win rate denominator includes every valid engine outcome, including ties and engine timeouts. Decisive-only rate has a separate denominator.',
		'',
		'| Profile | Composition | N valid | Attacker wins | Defender wins | Ties | Motor timeout | Win rate (all valid, Wilson 95%) |',
		'|---|---|---:|---:|---:|---:|---:|---|',
		...summary.combinations.map(
			row =>
				`| ${row.profileId} | ${row.compositionId} | ${row.completed} | ${row.attackerWins} | ${row.defenderWins} | ${row.ties} | ${row.engineTimeouts} | ${row.attackerWinRateAllValid.rate ?? 'n/a'} [${row.attackerWinRateAllValid.lower95 ?? 'n/a'}, ${row.attackerWinRateAllValid.upper95 ?? 'n/a'}] |`
		),
		'',
		'## Method limitations',
		'',
		'- This small validation sample does not justify balance changes or broad player success-rate claims.',
		'- Healing estimates may be provisional for initially injured X3 profiles under the inherited S2 cap.',
		'- Potential anti-air skills and observed hits are not evidence of skill-specific causality.',
		'- Long fights above 5 seconds are diagnostic flags only; the synchronous engine fight is not interrupted by the external campaign-duration limit.',
		'',
		'## Reproduction',
		'',
		'Use the exact versioned configuration in `meta.json` and the textual seed from each JSONL record with the repository-local CLI documented in `S3.md`.'
	].join('\n');

	await Promise.all([
		writeFile(join(outputDirectory, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', { flag: 'wx' }),
		writeFile(
			join(outputDirectory, 'results.jsonl'),
			run.results
				.map(record =>
					JSON.stringify({
						fightId: record.fightId,
						identity: {
							fightId: record.fightId,
							profileId: record.profileId,
							compositionId: record.compositionId,
							seedIndex: record.seedIndex
						},
						profileFingerprint: record.profileFingerprint,
						compositionFingerprint: record.compositionFingerprint,
						seed: record.seed,
						seedNumeric: record.seedNumeric,
						metrics: record.metrics
					})
				)
				.join('\n') + (run.results.length ? '\n' : ''),
			{ flag: 'wx' }
		),
		writeFile(join(outputDirectory, 'summary.csv'), summaryCsv(summary), { flag: 'wx' }),
		writeFile(join(outputDirectory, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' }),
		writeFile(join(outputDirectory, 'problem-seeds.json'), JSON.stringify(problems, null, 2) + '\n', { flag: 'wx' }),
		writeFile(join(outputDirectory, 'report.md'), lines + '\n', { flag: 'wx' })
	]);
	return {
		outputDirectory,
		files: ['meta.json', 'results.jsonl', 'summary.csv', 'summary.json', 'problem-seeds.json', 'report.md']
	};
};
