/**
 * S0c isolated fight-engine benchmark.
 * Run from app/server with: node --import tsx test/benchmarks/fightEngine.s0c.ts
 * Uses only synthetic fighters and the pure shared fight calculator.
 */
import { execFileSync } from 'node:child_process';
import { arch, availableParallelism, cpus, freemem, platform, release, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';

import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import type { FightStep } from '@dinorpg/core/models/fight/fightStep.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';

import { calculateFightVsMonsters } from '../../src/utils/fight/calculateFightVsMonsters.js';
import type { DinozToGetFighter } from '../../src/utils/fight/fight.mapper.js';

const RUNS_PER_CASE = 20;
const WARMUPS_PER_CASE = 2;
const MAX_SINGLE_FIGHT_MS = 5_000;
const place = PlaceEnum.PORT_MONSTRUEUX;
const syntheticUser = { id: 's0c-synthetic-user', cooker: false };

type CaseDefinition = {
	id: string;
	description: string;
	input: string;
	team: () => DinozToGetFighter[];
	monsters: () => MonsterFiche[];
	trackedSkills: Skill[];
};

type FightRecord = {
	caseId: string;
	seed: string;
	result: string;
	elapsedMs: number;
	steps: number;
	turns: number;
	internalTimeout: 'engine-max-turns' | null;
	trackedSkillAnnouncements: Record<string, number>;
	dynamicArrivals: number;
	revivalsObservedFromHistory: number;
};

const createDinoz = (id: number, level: number): DinozToGetFighter => ({
	id,
	userId: 's0c-synthetic-user',
	name: `S0c synthetic ${id}`,
	level,
	life: 100,
	maxLife: 100,
	nbrUpFire: 3,
	nbrUpWood: 2,
	nbrUpWater: 2,
	nbrUpLightning: 2,
	nbrUpAir: 2,
	display: 'st00000000000000',
	items: [],
	skills: [],
	status: [],
	catches: []
});

const cloneMonster = (monster: MonsterFiche): MonsterFiche => ({
	...monster,
	elements: { ...monster.elements },
	skills: monster.skills ? [...monster.skills] : undefined,
	zones: [...monster.zones]
});

const monster = (id: Monster): MonsterFiche => cloneMonster(monsterList[id]);

const cases: CaseDefinition[] = [
	{
		id: 'A-solo-simple',
		description: 'Un Dinoz nivel 20 contra un Goupignon con 10 HP y nivel 2.',
		input:
			'Dinoz: nivel 20, 100/100 HP, mejoras elementales 3/2/2/2/2, sin habilidades/estados/objetos; Goupignon: ficha original con hp=10 y nivel=2.',
		team: () => [createDinoz(101, 20)],
		monsters: () => [{ ...monster(Monster.GOUPIGNON), hp: 10, level: 2 }],
		trackedSkills: []
	},
	{
		id: 'B-group-multiple-opponents',
		description: 'Tres Dinoz nivel 20 contra Goupignon, Wolf y Pira.',
		input:
			'Tres Dinoz nivel 20, cada uno 100/100 HP, mejoras elementales 3/2/2/2/2, sin habilidades/estados/objetos; enemigos con fichas originales Goupignon, Wolf y Pira.',
		team: () => [createDinoz(201, 20), createDinoz(202, 20), createDinoz(203, 20)],
		monsters: () => [Monster.GOUPIGNON, Monster.WOLF, Monster.PIRA].map(monster),
		trackedSkills: []
	},
	{
		id: 'C-mouktiz-summons',
		description: 'Dos Dinoz nivel 20 contra Mouktiz, permitiendo que invoque naturalmente a Minimouk.',
		input:
			'Dos Dinoz nivel 20, cada uno 100/100 HP, mejoras elementales 3/2/2/2/2, sin habilidades/estados/objetos; Mouktiz con ficha original y eventos M_UNTOUCHABLE, M_MOUKTIZ_SUMMON y M_INITIATIVE_RESET.',
		team: () => [createDinoz(301, 20), createDinoz(302, 20)],
		monsters: () => [monster(Monster.MOUKTIZ)],
		trackedSkills: [Skill.M_MOUKTIZ_SUMMON]
	},
	{
		id: 'D-mantooze-heal-revival',
		description: 'Dos Dinoz nivel 25 contra dos Mantooze con curación grupal y resurrección.',
		input:
			'Dos Dinoz nivel 25, cada uno 100/100 HP, mejoras elementales 3/2/2/2/2, sin habilidades/estados/objetos; dos Mantooze con fichas originales, M_LAST_BREATH y M_HEAL_GROUP.',
		team: () => [createDinoz(401, 25), createDinoz(402, 25)],
		monsters: () => [monster(Monster.MANTOOZE), monster(Monster.MANTOOZE)],
		trackedSkills: [Skill.M_LAST_BREATH, Skill.M_HEAL_GROUP]
	},
	{
		id: 'E-frukopter-mixed-group',
		description: 'Dos Dinoz nivel 30 contra Frukopter, Wolf y Pira.',
		input:
			'Dos Dinoz nivel 30, cada uno 100/100 HP, mejoras elementales 3/2/2/2/2, sin habilidades/estados/objetos; enemigos con fichas originales Frukopter, Wolf y Pira.',
		team: () => [createDinoz(501, 30), createDinoz(502, 30)],
		monsters: () => [Monster.FRUKOPTER, Monster.WOLF, Monster.PIRA].map(monster),
		trackedSkills: [Skill.M_FRUKOPTER_FLIGHT]
	}
];

const gitRead = (args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();
const repositoryRoot = gitRead(['rev-parse', '--show-toplevel']);
const gitStatus = gitRead(['status', '--porcelain']);
const memoryMb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 100) / 100;

const quantileNearestRank = (values: number[], quantile: number): number | null => {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	// Nearest-rank uses ceil(p * N); p99 at N=100 selects the 99th ordered value.
	return sorted[Math.ceil(quantile * sorted.length) - 1];
};

const summarize = (records: FightRecord[]) => {
	const durations = records.map(record => record.elapsedMs).sort((a, b) => a - b);
	const totalMs = durations.reduce((sum, value) => sum + value, 0);
	const outcomeCounts: Record<string, number> = {};
	for (const record of records) outcomeCounts[record.result] = (outcomeCounts[record.result] ?? 0) + 1;
	return {
		completed: records.length,
		outcomeCounts,
		timeoutCount: records.filter(record => record.internalTimeout !== null).length,
		totalSimulationMs: Math.round(totalMs * 1_000) / 1_000,
		meanMs: durations.length ? Math.round((totalMs / durations.length) * 1_000) / 1_000 : null,
		medianMs: quantileNearestRank(durations, 0.5),
		p90Ms: quantileNearestRank(durations, 0.9),
		p95Ms: quantileNearestRank(durations, 0.95),
		p99Ms: quantileNearestRank(durations, 0.99),
		minMs: durations[0] ?? null,
		maxMs: durations.at(-1) ?? null,
		fightsPerSecond: totalMs > 0 ? Math.round((records.length / (totalMs / 1_000)) * 100) / 100 : null,
		totalSteps: records.reduce((sum, record) => sum + record.steps, 0),
		meanSteps: records.length
			? Math.round((records.reduce((sum, record) => sum + record.steps, 0) / records.length) * 100) / 100
			: null,
		meanNewTurnSteps: records.length
			? Math.round((records.reduce((sum, record) => sum + record.turns, 0) / records.length) * 100) / 100
			: null
	};
};

const skillAnnouncementCounts = (steps: FightStep[], trackedSkills: Skill[]) =>
	Object.fromEntries(
		trackedSkills.map(skill => [
			String(skill),
			steps.filter(step => step.action === 'skillAnnounce' && step.skill === skill).length
		])
	);

const countRevivesFromHistory = (steps: FightStep[]) => {
	const deadIds = new Set<number>();
	let revives = 0;
	for (const step of steps) {
		if (step.action === 'death') deadIds.add(step.fighter.id);
		if (step.action === 'heal' && deadIds.has(step.fighter.id) && step.hp > 0) {
			deadIds.delete(step.fighter.id);
			revives++;
		}
	}
	return revives;
};

let externallyInterrupted = false;
process.once('SIGINT', () => {
	externallyInterrupted = true;
});
process.once('SIGTERM', () => {
	externallyInterrupted = true;
});

if (process.env.DATABASE_URL) {
	throw new Error('S0c must run without DATABASE_URL; remove it from this process environment before running.');
}

const reproducibilityChecks: { caseId: string; seed: string; identical: boolean; error?: string }[] = [];
for (const testCase of cases) {
	const seed = `s0c-repro-${testCase.id}-01`;
	try {
		const first = calculateFightVsMonsters(testCase.team(), syntheticUser, place, testCase.monsters(), seed);
		const repeated = calculateFightVsMonsters(testCase.team(), syntheticUser, place, testCase.monsters(), seed);
		const identical = JSON.stringify(first) === JSON.stringify(repeated);
		reproducibilityChecks.push({ caseId: testCase.id, seed, identical });
	} catch (error) {
		reproducibilityChecks.push({
			caseId: testCase.id,
			seed,
			identical: false,
			error: error instanceof Error ? (error.stack ?? error.message) : String(error)
		});
	}
}

const warmupErrors: { caseId: string; seed: string; error: string }[] = [];
let warmupsCompleted = 0;
for (const testCase of cases) {
	for (let index = 0; index < WARMUPS_PER_CASE; index++) {
		const seed = `s0c-warmup-${testCase.id}-${String(index + 1).padStart(2, '0')}`;
		try {
			calculateFightVsMonsters(testCase.team(), syntheticUser, place, testCase.monsters(), seed);
			warmupsCompleted++;
		} catch (error) {
			warmupErrors.push({
				caseId: testCase.id,
				seed,
				error: error instanceof Error ? (error.stack ?? error.message) : String(error)
			});
		}
	}
}

const memoryBefore = process.memoryUsage();
let maxObservedRss = memoryBefore.rss;
let maxObservedHeapUsed = memoryBefore.heapUsed;
let memorySampleCount = 1;
const measuredRecords: FightRecord[] = [];
const errors: { caseId: string; seed: string; error: string }[] = [];
let abortReason: string | null = reproducibilityChecks.some(check => !check.identical)
	? 'reproducibility-failure'
	: warmupErrors.length
		? 'warmup-error'
		: null;
const benchmarkStarted = performance.now();

outer: for (const testCase of cases) {
	for (let index = 0; index < RUNS_PER_CASE; index++) {
		if (abortReason) break outer;
		if (externallyInterrupted) {
			abortReason = 'external-interruption';
			break outer;
		}
		const seed = `s0c-${testCase.id}-${String(index + 1).padStart(2, '0')}`;
		try {
			const team = testCase.team();
			const monsters = testCase.monsters();
			const started = performance.now();
			const result = calculateFightVsMonsters(team, syntheticUser, place, monsters, seed);
			const elapsedMs = performance.now() - started;
			measuredRecords.push({
				caseId: testCase.id,
				seed,
				result: FightOutcome[result.outcome],
				elapsedMs: Math.round(elapsedMs * 1_000) / 1_000,
				steps: result.steps.length,
				turns: result.steps.filter(step => step.action === 'newTurn').length,
				internalTimeout:
					result.outcome === FightOutcome.Timeout && !result.steps.some(step => step.action === 'timeLimit')
						? 'engine-max-turns'
						: null,
				trackedSkillAnnouncements: skillAnnouncementCounts(result.steps, testCase.trackedSkills),
				dynamicArrivals: result.steps.filter(step => step.action === 'arrive').length,
				revivalsObservedFromHistory: countRevivesFromHistory(result.steps)
			});
			const memory = process.memoryUsage();
			maxObservedRss = Math.max(maxObservedRss, memory.rss);
			maxObservedHeapUsed = Math.max(maxObservedHeapUsed, memory.heapUsed);
			memorySampleCount++;
			// This synchronous call cannot be interrupted here; this only prevents later runs after it returns.
			if (elapsedMs > MAX_SINGLE_FIGHT_MS) {
				abortReason = `single-fight-exceeded-${MAX_SINGLE_FIGHT_MS}ms`;
				break outer;
			}
		} catch (error) {
			errors.push({
				caseId: testCase.id,
				seed,
				error: error instanceof Error ? (error.stack ?? error.message) : String(error)
			});
			abortReason = 'technical-error';
			break outer;
		}
	}
}

const benchmarkElapsedMs = performance.now() - benchmarkStarted;
const memoryAfter = process.memoryUsage();
maxObservedRss = Math.max(maxObservedRss, memoryAfter.rss);
maxObservedHeapUsed = Math.max(maxObservedHeapUsed, memoryAfter.heapUsed);
memorySampleCount++;

const byCase = cases.map(testCase => {
	const records = measuredRecords.filter(record => record.caseId === testCase.id);
	const dinozInputs = testCase.team().map(({ id, userId, ...profile }) => ({ id, userId, ...profile }));
	return {
		id: testCase.id,
		description: testCase.description,
		input: testCase.input,
		dinozInputs,
		monsterFiches: testCase.monsters(),
		seeds: records.map(record => record.seed),
		metrics: summarize(records),
		specialMechanics: {
			trackedSkillAnnouncements: Object.fromEntries(
				testCase.trackedSkills.map(skill => [
					String(skill),
					records.reduce((sum, record) => sum + (record.trackedSkillAnnouncements[String(skill)] ?? 0), 0)
				])
			),
			dynamicArrivals: records.reduce((sum, record) => sum + record.dynamicArrivals, 0),
			revivalsObservedFromHistory: records.reduce((sum, record) => sum + record.revivalsObservedFromHistory, 0)
		},
		runs: records
	};
});

const resultDocument = {
	benchmark: 'DinoRPG Hispano S0c isolated fight engine',
	status: abortReason ? 'incomplete' : 'completed',
	abortReason,
	metadata: {
		node: process.version,
		operatingSystem: `${platform()} ${release()} (${arch()})`,
		cpuModel: cpus()[0]?.model ?? 'unknown',
		logicalCpuCount: cpus().length,
		availableParallelism: availableParallelism(),
		physicalCoreCount: 'unavailable via permitted local APIs',
		memoryTotalMb: memoryMb(totalmem()),
		memoryFreeBeforeMb: memoryMb(freemem()),
		commit: gitRead(['rev-parse', 'HEAD']),
		worktreeModified: Boolean(gitStatus),
		worktreeStatusLineCount: gitStatus ? gitStatus.split(/\r?\n/).length : 0,
		repositoryRoot,
		databaseUrlPresent: false,
		parallelWorkers: 1,
		place: PlaceEnum[place],
		fightRules: 'MONSTER_FIGHT_RULES through calculateFightVsMonsters; no timeout, no custom scripted encounter',
		runsPerCase: RUNS_PER_CASE,
		warmupsPerCase: WARMUPS_PER_CASE,
		warmupsCompleted,
		warmupErrors,
		reproducibilityChecks,
		reproducibilityRuns: reproducibilityChecks.length * 2,
		maxSingleFightPostCompletionStopThresholdMs: MAX_SINGLE_FIGHT_MS
	},
	measurement: {
		wallTimeMs: Math.round(benchmarkElapsedMs * 1_000) / 1_000,
		completedCombats: measuredRecords.length,
		attemptedCombats: measuredRecords.length + errors.length,
		errorCount: errors.length,
		errors,
		timeoutCount: measuredRecords.filter(record => record.internalTimeout !== null).length,
		globalMetrics: summarize(measuredRecords),
		sequentialProjectionsSeconds: Object.fromEntries(
			[1_000, 5_000, 10_000, 33_000].map(count => {
				const meanMs = summarize(measuredRecords).meanMs;
				return [String(count), meanMs === null ? null : Math.round((count * meanMs) / 1_000)];
			})
		),
		memory: {
			before: { rssMb: memoryMb(memoryBefore.rss), heapUsedMb: memoryMb(memoryBefore.heapUsed) },
			after: { rssMb: memoryMb(memoryAfter.rss), heapUsedMb: memoryMb(memoryAfter.heapUsed) },
			maxSampled: { rssMb: memoryMb(maxObservedRss), heapUsedMb: memoryMb(maxObservedHeapUsed) },
			method: `process.memoryUsage() sampled before measurement, after each completed combat, and after measurement (${memorySampleCount} samples); sampled maximum is not an exact peak.`
		},
		turnDefinition:
			"Count of engine 'newTurn' steps. It represents actionable turns emitted by the runtime, not animation steps or the private generateFight loop counter.",
		percentileMethod:
			'Nearest-rank percentile; p99 over 100 combats is the 99th ordered value, not necessarily the maximum.',
		projectionMethod:
			'Sequential projections use the measured mean simulation milliseconds per completed combat; they are linear estimates and do not include setup or long-run process effects.'
	},
	byCase,
	allCombatRuns: measuredRecords
};

console.log(JSON.stringify(resultDocument, null, 2));
if (abortReason || measuredRecords.length !== RUNS_PER_CASE * cases.length || errors.length) process.exitCode = 1;
