import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';

import type { FightMetrics } from './combatMetrics.js';
import type { S3PlannedFight } from './cuzcusExperiment.js';

export type FightOutcomeName = 'AttackerWin' | 'DefenderWin' | 'Tie' | 'Timeout';

export interface S3FightRecord {
	fightId: string;
	experimentHash: string;
	profileId: string;
	profileFingerprint: string;
	compositionId: string;
	compositionFingerprint: string;
	seedIndex: number;
	seed: string;
	seedNumeric: number;
	metrics: FightMetrics;
}

export interface S3FightFailure {
	fightId: string;
	experimentHash: string;
	profileId: string;
	profileFingerprint: string;
	compositionId: string;
	compositionFingerprint: string;
	seedIndex: number;
	seed: string;
	seedNumeric: number;
	errorName: string;
	errorMessage: string;
}

export interface NumericSummary {
	count: number;
	mean: number | null;
	median: number | null;
	min: number | null;
	max: number | null;
	sampleStandardDeviation: number | null;
	p90: number | null;
	p95: number | null;
	p99: number | null;
}

export interface WilsonInterval {
	successes: number;
	denominator: number;
	rate: number | null;
	lower95: number | null;
	upper95: number | null;
}

export interface S3CombinationSummary {
	profileId: string;
	profileFingerprint: string;
	compositionId: string;
	compositionFingerprint: string;
	planned: number;
	attempted: number;
	completed: number;
	attackerWins: number;
	defenderWins: number;
	ties: number;
	engineTimeouts: number;
	executionErrors: number;
	notExecuted: number;
	campaignComplete: boolean;
	attackerWinRateAllValid: WilsonInterval;
	attackerWinRateDecisiveOnly: WilsonInterval;
	metrics: {
		turnCount: NumericSummary;
		stepCount: NumericSummary;
		dinozEffectiveDamageReceived: NumericSummary;
		dinozNetHpLoss: NumericSummary;
		dinozEffectiveHpHealed: NumericSummary;
		directHitHpDamageByAttackSide: NumericSummary;
		directHitHpDamageByDefenseSide: NumericSummary;
		unattributedHpLoss: NumericSummary;
		effectiveHealGroupHp: NumericSummary;
		mouktizInvocations: NumericSummary;
		mantoozeResurrections: NumericSummary;
		executionDurationMs: NumericSummary;
	};
}

export interface S3CampaignSummary {
	formatVersion: 's3a-summary-v1';
	completed: boolean;
	planned: number;
	attempted: number;
	validResults: number;
	executionErrors: number;
	notExecuted: number;
	combinations: S3CombinationSummary[];
}

const finite = (value: number): number | null => (Number.isFinite(value) ? value : null);

export const nearestRank = (values: readonly number[], p: number): number | null => {
	if (values.length === 0) return null;
	if (!Number.isFinite(p) || p <= 0 || p > 1) throw new Error('Nearest-rank percentile must be in (0, 1].');
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.ceil(p * sorted.length) - 1] ?? null;
};

export const summarizeNumbers = (rawValues: readonly number[]): NumericSummary => {
	const values = rawValues.filter(Number.isFinite).sort((a, b) => a - b);
	if (values.length === 0) {
		return {
			count: 0,
			mean: null,
			median: null,
			min: null,
			max: null,
			sampleStandardDeviation: null,
			p90: null,
			p95: null,
			p99: null
		};
	}
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	const middle = Math.floor(values.length / 2);
	const median = values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
	const variance =
		values.length < 2 ? null : values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
	return {
		count: values.length,
		mean: finite(mean),
		median: finite(median),
		min: finite(values[0]),
		max: finite(values[values.length - 1]),
		sampleStandardDeviation: variance === null ? null : finite(Math.sqrt(variance)),
		p90: nearestRank(values, 0.9),
		p95: nearestRank(values, 0.95),
		p99: nearestRank(values, 0.99)
	};
};

/** Two-sided 95% Wilson score interval for a binomial proportion. */
export const wilson95 = (successes: number, denominator: number): WilsonInterval => {
	if (!Number.isInteger(successes) || successes < 0) throw new Error('successes must be a non-negative integer.');
	if (!Number.isInteger(denominator) || denominator < 0 || successes > denominator) {
		throw new Error('denominator must be a non-negative integer no smaller than successes.');
	}
	if (denominator === 0) return { successes, denominator, rate: null, lower95: null, upper95: null };
	const z = 1.959963984540054;
	const z2 = z * z;
	const p = successes / denominator;
	const scale = 1 + z2 / denominator;
	const center = (p + z2 / (2 * denominator)) / scale;
	const radius = (z * Math.sqrt((p * (1 - p) + z2 / (4 * denominator)) / denominator)) / scale;
	return {
		successes,
		denominator,
		rate: finite(p),
		lower95: finite(Math.max(0, center - radius)),
		upper95: finite(Math.min(1, center + radius))
	};
};

const outcomeFor = (record: S3FightRecord): FightOutcomeName => record.metrics.deterministic.outcome;

const sumDinoz = (
	record: S3FightRecord,
	select: (fighter: FightMetrics['deterministic']['combatants'][number]) => number
) =>
	record.metrics.deterministic.combatants
		.filter(fighter => fighter.type === FighterType.DINOZ && fighter.side === 'attack')
		.reduce((sum, fighter) => sum + select(fighter), 0);

const numericMetrics = (records: readonly S3FightRecord[]): S3CombinationSummary['metrics'] => {
	const d = records.map(record => record.metrics.deterministic);
	return {
		turnCount: summarizeNumbers(d.map(metrics => metrics.turnCount)),
		stepCount: summarizeNumbers(d.map(metrics => metrics.stepCount)),
		dinozEffectiveDamageReceived: summarizeNumbers(
			records.map(record => sumDinoz(record, fighter => fighter.effectiveHpDamageReceived))
		),
		dinozNetHpLoss: summarizeNumbers(records.map(record => sumDinoz(record, fighter => fighter.netHpLoss))),
		dinozEffectiveHpHealed: summarizeNumbers(
			records.map(record => sumDinoz(record, fighter => fighter.effectiveHpHealed))
		),
		directHitHpDamageByAttackSide: summarizeNumbers(
			d.map(metrics => metrics.effectiveDamage.directHitHpDamageBySide.attack)
		),
		directHitHpDamageByDefenseSide: summarizeNumbers(
			d.map(metrics => metrics.effectiveDamage.directHitHpDamageBySide.defense)
		),
		unattributedHpLoss: summarizeNumbers(d.map(metrics => metrics.effectiveDamage.unattributedHpLoss)),
		effectiveHealGroupHp: summarizeNumbers(d.map(metrics => metrics.mantooze.effectiveHealGroupHp)),
		mouktizInvocations: summarizeNumbers(d.map(metrics => metrics.mouktiz.effectiveInvocations)),
		mantoozeResurrections: summarizeNumbers(d.map(metrics => metrics.mantooze.effectiveResurrections)),
		executionDurationMs: summarizeNumbers(records.map(record => record.metrics.performance.executionDurationMs ?? NaN))
	};
};

export const aggregateS3Campaign = (params: {
	planned: readonly S3PlannedFight[];
	results: readonly S3FightRecord[];
	failures: readonly S3FightFailure[];
	completed: boolean;
}): S3CampaignSummary => {
	const plannedIds = new Set(params.planned.map(fight => fight.fightId));
	if (plannedIds.size !== params.planned.length) throw new Error('Planned fight IDs must be unique.');
	const plannedById = new Map(params.planned.map(fight => [fight.fightId, fight]));
	const observedIds = new Set<string>();
	for (const item of [...params.results, ...params.failures]) {
		const expected = plannedById.get(item.fightId);
		if (!expected) throw new Error(`Observed unplanned fight ${item.fightId}.`);
		if (observedIds.has(item.fightId)) throw new Error(`Fight ${item.fightId} has multiple outcomes.`);
		if (
			item.experimentHash !== expected.experimentHash ||
			item.profileId !== expected.profileId ||
			item.profileFingerprint !== expected.profileFingerprint ||
			item.compositionId !== expected.compositionId ||
			item.compositionFingerprint !== expected.compositionFingerprint ||
			item.seed !== expected.seed ||
			item.seedIndex !== expected.seedIndex ||
			item.seedNumeric !== expected.seedNumeric
		)
			throw new Error(`Observed fight ${item.fightId} does not match its planned identity.`);
		observedIds.add(item.fightId);
	}
	for (const record of params.results) {
		if (record.metrics.deterministic.seed !== record.seed)
			throw new Error(`Metrics seed mismatch for ${record.fightId}.`);
	}
	const plansByKey = new Map<string, S3PlannedFight[]>();
	for (const fight of params.planned) {
		const key = `${fight.compositionId}\0${fight.profileId}`;
		plansByKey.set(key, [...(plansByKey.get(key) ?? []), fight]);
	}
	const resultByKey = new Map<string, S3FightRecord[]>();
	for (const record of params.results) {
		const key = `${record.compositionId}\0${record.profileId}`;
		resultByKey.set(key, [...(resultByKey.get(key) ?? []), record]);
	}
	const failureByKey = new Map<string, S3FightFailure[]>();
	for (const failure of params.failures) {
		const key = `${failure.compositionId}\0${failure.profileId}`;
		failureByKey.set(key, [...(failureByKey.get(key) ?? []), failure]);
	}
	const combinations: S3CombinationSummary[] = [];
	for (const [key, plans] of plansByKey) {
		const first = plans[0];
		if (!first) continue;
		const results = resultByKey.get(key) ?? [];
		const failures = failureByKey.get(key) ?? [];
		const counts = { attackerWins: 0, defenderWins: 0, ties: 0, engineTimeouts: 0 };
		for (const result of results) {
			switch (outcomeFor(result)) {
				case 'AttackerWin':
					counts.attackerWins++;
					break;
				case 'DefenderWin':
					counts.defenderWins++;
					break;
				case 'Tie':
					counts.ties++;
					break;
				case 'Timeout':
					counts.engineTimeouts++;
					break;
				default:
					throw new Error(`Unsupported motor outcome: ${String(outcomeFor(result))}.`);
			}
		}
		const completed = results.length;
		const decisive = counts.attackerWins + counts.defenderWins;
		const attempted = completed + failures.length;
		const planned = plans.length;
		combinations.push({
			profileId: first.profileId,
			profileFingerprint: first.profileFingerprint,
			compositionId: first.compositionId,
			compositionFingerprint: first.compositionFingerprint,
			planned,
			attempted,
			completed,
			...counts,
			executionErrors: failures.length,
			notExecuted: Math.max(0, planned - attempted),
			campaignComplete: attempted === planned && failures.length === 0,
			attackerWinRateAllValid: wilson95(counts.attackerWins, completed),
			attackerWinRateDecisiveOnly: wilson95(counts.attackerWins, decisive),
			metrics: numericMetrics(results)
		});
	}
	const planned = params.planned.length;
	const attempted = params.results.length + params.failures.length;
	return {
		formatVersion: 's3a-summary-v1',
		completed: params.completed && attempted === planned && params.failures.length === 0,
		planned,
		attempted,
		validResults: params.results.length,
		executionErrors: params.failures.length,
		notExecuted: Math.max(0, planned - attempted),
		combinations
	};
};

export const fightRecordProjection = (record: S3FightRecord): unknown => ({
	fightId: record.fightId,
	experimentHash: record.experimentHash,
	profileId: record.profileId,
	profileFingerprint: record.profileFingerprint,
	compositionId: record.compositionId,
	compositionFingerprint: record.compositionFingerprint,
	seedIndex: record.seedIndex,
	seed: record.seed,
	seedNumeric: record.seedNumeric,
	metrics: record.metrics.deterministic
});

export const compositeCombatantId = (fightId: string, combatantId: number): string => `${fightId}:${combatantId}`;

export const mapOutcomeName = (value: string): FightOutcomeName => {
	if (value === 'AttackerWin' || value === 'DefenderWin' || value === 'Tie' || value === 'Timeout') return value;
	throw new Error(`Unknown fight outcome "${value}".`);
};
