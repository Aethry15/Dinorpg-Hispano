import { performance } from 'node:perf_hooks';

import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import type { PrepareStep } from '@dinorpg/core/models/fight/fightStep.js';

import { calculateFightVsMonsters } from '../../src/utils/fight/calculateFightVsMonsters.js';
import { extractFightMetrics, type InitialCombatantIdentity } from './combatMetrics.js';
import {
	assertNoSeedCollisions,
	getSyntheticProfileMap,
	materializeComposition,
	planS3Fights,
	type S3CampaignConfig,
	type S3PlannedFight
} from './cuzcusExperiment.js';
import {
	aggregateS3Campaign,
	type FightOutcomeName,
	type S3FightFailure,
	type S3FightRecord
} from './cuzcusStatistics.js';
import { buildCombatTeam } from './syntheticProfiles.js';

export interface S3CampaignRun {
	config: S3CampaignConfig;
	planned: S3PlannedFight[];
	results: S3FightRecord[];
	failures: S3FightFailure[];
	summary: ReturnType<typeof aggregateS3Campaign>;
	completed: boolean;
	stopReason: 'completed' | 'completed-with-errors' | 'max-combats' | 'max-duration' | 'interrupted';
	durationMs: number;
}

const outcomeName = (outcome: FightOutcome): FightOutcomeName => {
	const name = FightOutcome[outcome];
	if (name !== 'AttackerWin' && name !== 'DefenderWin' && name !== 'Tie' && name !== 'Timeout') {
		throw new Error(`Unsupported fight outcome ${String(name)}.`);
	}
	return name;
};

const identitiesFromPrepare = (
	prepare: PrepareStep | undefined,
	dinozIds: ReadonlySet<number>
): InitialCombatantIdentity[] => {
	if (!prepare) throw new Error('Fight result did not include a prepare step.');
	const identities: InitialCombatantIdentity[] = [...dinozIds].map(id => ({ id, side: 'attack', role: 'dinoz' }));
	for (const fighter of [...prepare.dinozList, ...prepare.monsterList]) {
		if (dinozIds.has(fighter.fid) || identities.some(identity => identity.id === fighter.fid)) continue;
		identities.push({ id: fighter.fid, side: 'defense', role: 'monster' });
	}
	return identities;
};

export const executeS3Campaign = (params: {
	config: S3CampaignConfig;
	shouldStop?: () => boolean;
	onProgress?: (completed: number, planned: number) => void;
}): S3CampaignRun => {
	const started = performance.now();
	const planned = planS3Fights(params.config);
	assertNoSeedCollisions(planned);
	const profiles = getSyntheticProfileMap();
	const results: S3FightRecord[] = [];
	const failures: S3FightFailure[] = [];
	let stopReason: S3CampaignRun['stopReason'] = 'completed';

	for (const [index, fight] of planned.entries()) {
		if (params.shouldStop?.()) {
			stopReason = 'interrupted';
			break;
		}
		if (index >= params.config.maxCombats) {
			stopReason = 'max-combats';
			break;
		}
		if (params.config.maxDurationMs !== null && performance.now() - started >= params.config.maxDurationMs) {
			stopReason = 'max-duration';
			break;
		}
		const profile = profiles.get(fight.profileId);
		if (!profile || profile.fingerprint !== fight.profileFingerprint) {
			throw new Error(`Synthetic profile fingerprint mismatch for ${fight.profileId}.`);
		}
		try {
			const team = buildCombatTeam(profile, 100_000);
			const monsters = materializeComposition(fight.compositionId);
			const beganFight = performance.now();
			const result = calculateFightVsMonsters(
				team,
				{ id: `synthetic-${profile.id}`, cooker: false },
				PlaceEnum.PORT_MONSTRUEUX,
				monsters,
				fight.seed
			);
			const durationMs = performance.now() - beganFight;
			const prepare = result.steps.find((step): step is PrepareStep => step.action === 'prepare');
			const metrics = extractFightMetrics({
				result,
				profile,
				initialRoster: identitiesFromPrepare(prepare, new Set(team.map(member => member.id))),
				executionDurationMs: durationMs
			});
			if (metrics.deterministic.seed !== fight.seed)
				throw new Error('Engine returned a different seed than requested.');
			// Ensure the outcome is representable before accepting its metrics.
			outcomeName(result.outcome);
			results.push({ ...fight, metrics });
		} catch (error) {
			failures.push({
				...fight,
				errorName: error instanceof Error ? error.name : 'UnknownError',
				errorMessage: error instanceof Error ? error.message : String(error)
			});
		}
		params.onProgress?.(results.length + failures.length, planned.length);
	}

	if (stopReason === 'completed' && results.length + failures.length < planned.length) stopReason = 'max-combats';
	if (stopReason === 'completed' && failures.length > 0) stopReason = 'completed-with-errors';
	const durationMs = performance.now() - started;
	const completed = stopReason === 'completed' && results.length + failures.length === planned.length;
	const summary = aggregateS3Campaign({ planned, results, failures, completed });
	return { config: params.config, planned, results, failures, summary, completed, stopReason, durationMs };
};
