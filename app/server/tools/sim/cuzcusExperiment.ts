import { createHash } from 'node:crypto';

import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';

import { MONSTER_FIGHT_RULES } from '../../src/utils/fight/fight.mapper.js';
import { hashStringToInt } from '../../src/utils/prng.js';
import { FIGHT_METRICS_VERSION } from './combatMetrics.js';
import {
	generateSyntheticProfiles,
	type ProfileId,
	SYNTHETIC_PROFILE_VERSION,
	type SyntheticCombatProfile
} from './syntheticProfiles.js';

export const S3_FORMAT_VERSION = 's3a-v1';
export const S3_SEED_SCHEME_VERSION = 'sim-seed-v1';
export const S3_MAX_SEEDS_PER_COMBINATION = 500;
export const S3A_MAX_SEEDS_PER_COMBINATION = 5;
export const S3_DEFAULT_MAX_COMBATS = 5;
export const S3_LONG_FIGHT_DIAGNOSTIC_MS = 5_000;

export type CompositionSource = { kind: 'monster'; id: Monster } | { kind: 'boss'; id: Boss };

export interface CompositionMemberDefinition {
	source: CompositionSource;
	quantity: number;
	level?: number;
	hp?: number;
}

export interface CuzcusCompositionDefinition {
	id: string;
	description: string;
	members: readonly CompositionMemberDefinition[];
}

export interface EffectiveCompositionMember {
	source: CompositionSource;
	quantity: number;
	level: number;
	hp: number;
	fiche: MonsterFiche;
}

export interface S3CampaignConfig {
	formatVersion: typeof S3_FORMAT_VERSION;
	experimentHash: string;
	campaignId: string;
	seedSchemeVersion: typeof S3_SEED_SCHEME_VERSION;
	seedNamespace: string;
	profiles: ProfileId[];
	compositions: string[];
	profileFingerprints: Record<ProfileId, string>;
	compositionFingerprints: Record<string, string>;
	seedsPerCombination: number;
	seedIndexStart: number;
	maxCombats: number;
	maxDurationMs: number | null;
	place: PlaceEnum;
	metricVersion: typeof FIGHT_METRICS_VERSION;
	fightRules: { kind: 'monster' } & typeof MONSTER_FIGHT_RULES;
}

export interface S3PlannedFight {
	fightId: string;
	experimentHash: string;
	profileId: ProfileId;
	profileFingerprint: string;
	compositionId: string;
	compositionFingerprint: string;
	seedIndex: number;
	seed: string;
	seedNumeric: number;
}

export const CUZCUS_COMPOSITIONS: readonly CuzcusCompositionDefinition[] = [
	{
		id: 'C1',
		description: 'Frukopter + Mouktiz; experimental level 50, 100 HP each.',
		members: [
			{ source: { kind: 'monster', id: Monster.FRUKOPTER }, quantity: 1, level: 50, hp: 100 },
			{ source: { kind: 'monster', id: Monster.MOUKTIZ }, quantity: 1, level: 50, hp: 100 }
		]
	},
	{
		id: 'C2',
		description: 'Frukopter + 3 initial Minimouks; experimental level 48, 100 HP each.',
		members: [
			{ source: { kind: 'monster', id: Monster.FRUKOPTER }, quantity: 1, level: 48, hp: 100 },
			{ source: { kind: 'monster', id: Monster.MINIMOUK }, quantity: 3, level: 48, hp: 100 }
		]
	},
	{
		id: 'C3',
		description: 'Mantooze + 3 initial Minimouks; experimental level 43, 80 HP each.',
		members: [
			{ source: { kind: 'monster', id: Monster.MANTOOZE }, quantity: 1, level: 43, hp: 80 },
			{ source: { kind: 'monster', id: Monster.MINIMOUK }, quantity: 3, level: 43, hp: 80 }
		]
	},
	{
		id: 'C4',
		description: 'Mantooze + Mouktiz; experimental level 45, 80 HP each.',
		members: [
			{ source: { kind: 'monster', id: Monster.MANTOOZE }, quantity: 1, level: 45, hp: 80 },
			{ source: { kind: 'monster', id: Monster.MOUKTIZ }, quantity: 1, level: 45, hp: 80 }
		]
	},
	{
		id: 'C5',
		description: 'Mantooze + 2 initial Minimouks; experimental level 37, 70 HP each.',
		members: [
			{ source: { kind: 'monster', id: Monster.MANTOOZE }, quantity: 1, level: 37, hp: 70 },
			{ source: { kind: 'monster', id: Monster.MINIMOUK }, quantity: 2, level: 37, hp: 70 }
		]
	},
	{
		id: 'C6',
		description: 'Demyom Defender boss fiche, experimental level 30 and 100 HP (not historical 300 HP).',
		members: [{ source: { kind: 'boss', id: Boss.DEMYOM_DEFENDER }, quantity: 1, level: 30, hp: 100 }]
	},
	{
		id: 'C7',
		description: 'Mouktiz alone at current fiche level 20 and 30 HP.',
		members: [{ source: { kind: 'monster', id: Monster.MOUKTIZ }, quantity: 1, hp: 30 }]
	},
	{
		id: 'C8',
		description: '3 initial Minimouks at current fiche level 6 and 30 HP each.',
		members: [{ source: { kind: 'monster', id: Monster.MINIMOUK }, quantity: 3, hp: 30 }]
	},
	{
		id: 'C9',
		description: '5 initial Minimouks at current fiche level 6 and 50 HP each.',
		members: [{ source: { kind: 'monster', id: Monster.MINIMOUK }, quantity: 5, hp: 50 }]
	},
	{
		id: 'C10',
		description: 'Mantooze alone at current fiche level 25 and 50 HP.',
		members: [{ source: { kind: 'monster', id: Monster.MANTOOZE }, quantity: 1, hp: 50 }]
	},
	{
		id: 'C11',
		description: 'Frukopter alone at current fiche level 30 and 70 HP.',
		members: [{ source: { kind: 'monster', id: Monster.FRUKOPTER }, quantity: 1, hp: 70 }]
	}
];

const compositionById = new Map(CUZCUS_COMPOSITIONS.map(composition => [composition.id, composition]));

export const canonicalJson = (value: unknown): string => {
	if (value === null) return 'null';
	if (value === undefined) return 'null';
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new Error('Non-finite numbers cannot be canonicalized.');
		return JSON.stringify(value);
	}
	if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (typeof value === 'object') {
		const record = value as Record<string, unknown>;
		return `{${Object.keys(record)
			.sort()
			.filter(key => record[key] !== undefined)
			.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
			.join(',')}}`;
	}
	throw new Error(`Unsupported canonical value type: ${typeof value}`);
};

export const sha256 = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex');

const sourceFiche = (source: CompositionSource): MonsterFiche => {
	const fiche = source.kind === 'boss' ? bossList[source.id] : monsterList[source.id];
	if (!fiche) throw new Error(`Unknown ${source.kind} fiche ${source.id}.`);
	return fiche;
};

export const cloneFiche = (fiche: MonsterFiche): MonsterFiche => ({
	...fiche,
	elements: { ...fiche.elements },
	skills: fiche.skills ? [...fiche.skills] : undefined,
	zones: [...fiche.zones],
	groups: fiche.groups?.map(group => ({ ...group })),
	events: fiche.events ? [...fiche.events] : undefined
});

export const resolveComposition = (definition: CuzcusCompositionDefinition): EffectiveCompositionMember[] =>
	definition.members.map(member => {
		if (!Number.isInteger(member.quantity) || member.quantity < 1) {
			throw new Error(`${definition.id}: quantity must be a positive integer.`);
		}
		const source = sourceFiche(member.source);
		const fiche = cloneFiche(source);
		const level = member.level ?? source.level;
		const hp = member.hp ?? source.hp;
		if (!Number.isInteger(level) || level < 1) throw new Error(`${definition.id}: invalid level for ${source.name}.`);
		if (!Number.isInteger(hp) || hp < 1) throw new Error(`${definition.id}: invalid HP for ${source.name}.`);
		fiche.level = level;
		fiche.hp = hp;
		return { source: member.source, quantity: member.quantity, level, hp, fiche };
	});

export const materializeComposition = (compositionId: string): MonsterFiche[] => {
	const definition = compositionById.get(compositionId);
	if (!definition) throw new Error(`Unknown Cuzcús composition "${compositionId}".`);
	return resolveComposition(definition).flatMap(member =>
		Array.from({ length: member.quantity }, () => cloneFiche(member.fiche))
	);
};

export const getCompositionFingerprint = (compositionId: string): string => {
	const definition = compositionById.get(compositionId);
	if (!definition) throw new Error(`Unknown Cuzcús composition "${compositionId}".`);
	return sha256({
		id: definition.id,
		members: resolveComposition(definition).map(({ source, quantity, level, hp, fiche }) => ({
			source,
			quantity,
			level,
			hp,
			fiche
		}))
	});
};

const allProfiles = (): SyntheticCombatProfile[] =>
	generateSyntheticProfiles().sort((a, b) => a.id.localeCompare(b.id));

export const getS3ExperimentHash = (): string => {
	const profiles = allProfiles();
	return sha256({
		experimentDefinition: 'hispano-cuzcus-simulation-s3a-v1',
		profileVersion: SYNTHETIC_PROFILE_VERSION,
		profiles: profiles.map(profile => ({ id: profile.id, version: profile.version, fingerprint: profile.fingerprint })),
		compositions: [...CUZCUS_COMPOSITIONS]
			.sort((a, b) => a.id.localeCompare(b.id))
			.map(composition => ({ id: composition.id, fingerprint: getCompositionFingerprint(composition.id) })),
		place: PlaceEnum.PORT_MONSTRUEUX,
		fightRules: { kind: 'monster', ...MONSTER_FIGHT_RULES },
		metricVersion: FIGHT_METRICS_VERSION,
		seedSchemeVersion: S3_SEED_SCHEME_VERSION
	});
};

const parseIdSelection = <T extends string>(ids: readonly T[], allowed: readonly string[], field: string): T[] => {
	if (ids.length === 0) throw new Error(`${field} selection must not be empty.`);
	if (new Set(ids).size !== ids.length) throw new Error(`${field} selection contains duplicates.`);
	for (const id of ids) if (!allowed.includes(id)) throw new Error(`Unknown ${field} "${id}".`);
	return [...ids].sort((a, b) => a.localeCompare(b));
};

export const createS3CampaignConfig = (options?: {
	profiles?: readonly ProfileId[];
	compositions?: readonly string[];
	seedsPerCombination?: number;
	seedIndexStart?: number;
	maxCombats?: number;
	maxDurationMs?: number | null;
	seedNamespace?: string;
}): S3CampaignConfig => {
	const profiles = allProfiles();
	const profileIds = parseIdSelection(
		options?.profiles ?? profiles.map(profile => profile.id),
		profiles.map(profile => profile.id),
		'profile'
	);
	const compositionIds = parseIdSelection(
		options?.compositions ?? CUZCUS_COMPOSITIONS.map(composition => composition.id),
		CUZCUS_COMPOSITIONS.map(composition => composition.id),
		'composition'
	);
	const seedsPerCombination = options?.seedsPerCombination ?? 1;
	const seedIndexStart = options?.seedIndexStart ?? 0;
	const maxCombats = options?.maxCombats ?? S3_DEFAULT_MAX_COMBATS;
	const maxDurationMs = options?.maxDurationMs ?? null;
	const seedNamespace = options?.seedNamespace ?? 'hispano-cuzcus-s3';
	if (
		!Number.isInteger(seedsPerCombination) ||
		seedsPerCombination < 1 ||
		seedsPerCombination > S3_MAX_SEEDS_PER_COMBINATION
	) {
		throw new Error(`seedsPerCombination must be an integer from 1 to ${S3_MAX_SEEDS_PER_COMBINATION}.`);
	}
	if (!Number.isInteger(seedIndexStart) || seedIndexStart < 0)
		throw new Error('seedIndexStart must be a non-negative integer.');
	if (!Number.isInteger(maxCombats) || maxCombats < 1) throw new Error('maxCombats must be a positive integer.');
	if (maxDurationMs !== null && (!Number.isFinite(maxDurationMs) || maxDurationMs < 1)) {
		throw new Error('maxDurationMs must be null or a positive finite number.');
	}
	if (!/^[A-Za-z0-9._-]{1,80}$/.test(seedNamespace)) throw new Error('seedNamespace contains unsupported characters.');
	const profileFingerprints = Object.fromEntries(profiles.map(profile => [profile.id, profile.fingerprint])) as Record<
		ProfileId,
		string
	>;
	const compositionFingerprints = Object.fromEntries(
		CUZCUS_COMPOSITIONS.map(composition => [composition.id, getCompositionFingerprint(composition.id)])
	);
	const experimentHash = getS3ExperimentHash();
	const executionParameters = {
		formatVersion: S3_FORMAT_VERSION,
		experimentHash,
		seedSchemeVersion: S3_SEED_SCHEME_VERSION,
		seedNamespace,
		profiles: profileIds,
		compositions: compositionIds,
		seedsPerCombination,
		seedIndexStart,
		maxCombats,
		maxDurationMs,
		place: PlaceEnum.PORT_MONSTRUEUX
	} satisfies Omit<
		S3CampaignConfig,
		'campaignId' | 'profileFingerprints' | 'compositionFingerprints' | 'metricVersion' | 'fightRules'
	>;
	return {
		...executionParameters,
		campaignId: `campaign-${sha256(executionParameters).slice(0, 24)}`,
		profileFingerprints,
		compositionFingerprints,
		metricVersion: FIGHT_METRICS_VERSION,
		fightRules: { kind: 'monster', ...MONSTER_FIGHT_RULES }
	};
};

export const createFightSeed = (
	config: Pick<S3CampaignConfig, 'seedNamespace' | 'experimentHash'>,
	compositionId: string,
	profileId: ProfileId,
	seedIndex: number
): string => {
	if (!Number.isInteger(seedIndex) || seedIndex < 0) throw new Error('seedIndex must be a non-negative integer.');
	return `sim:${S3_SEED_SCHEME_VERSION}:${config.seedNamespace}:${config.experimentHash}:${compositionId}:${profileId}:${seedIndex}`;
};

export const createFightId = (params: {
	experimentHash: string;
	compositionId: string;
	compositionFingerprint: string;
	profileId: ProfileId;
	profileFingerprint: string;
	seedIndex: number;
	seed: string;
}): string => `fight-${sha256(params).slice(0, 24)}`;

export const planS3Fights = (config: S3CampaignConfig): S3PlannedFight[] => {
	const planned: S3PlannedFight[] = [];
	for (const compositionId of config.compositions) {
		const compositionFingerprint = config.compositionFingerprints[compositionId];
		if (!compositionFingerprint) throw new Error(`Missing composition fingerprint for ${compositionId}.`);
		for (const profileId of config.profiles) {
			const profileFingerprint = config.profileFingerprints[profileId];
			if (!profileFingerprint) throw new Error(`Missing profile fingerprint for ${profileId}.`);
			for (let offset = 0; offset < config.seedsPerCombination; offset++) {
				const seedIndex = config.seedIndexStart + offset;
				const seed = createFightSeed(config, compositionId, profileId, seedIndex);
				planned.push({
					fightId: createFightId({
						experimentHash: config.experimentHash,
						compositionId,
						compositionFingerprint,
						profileId,
						profileFingerprint,
						seedIndex,
						seed
					}),
					experimentHash: config.experimentHash,
					profileId,
					profileFingerprint,
					compositionId,
					compositionFingerprint,
					seedIndex,
					seed,
					seedNumeric: hashStringToInt(seed)
				});
			}
		}
	}
	return planned;
};

export const assertNoSeedCollisions = (planned: readonly S3PlannedFight[]): void => {
	const seedByNumeric = new Map<number, string>();
	for (const fight of planned) {
		const existing = seedByNumeric.get(fight.seedNumeric);
		if (existing && existing !== fight.seed) {
			throw new Error(`Seed hash collision at numeric seed ${fight.seedNumeric}: "${existing}" and "${fight.seed}".`);
		}
		seedByNumeric.set(fight.seedNumeric, fight.seed);
	}
};

export const getSyntheticProfileMap = (): Map<ProfileId, SyntheticCombatProfile> =>
	new Map(allProfiles().map(profile => [profile.id, profile]));

export const getCompositionDefinition = (compositionId: string): CuzcusCompositionDefinition | undefined =>
	compositionById.get(compositionId);
