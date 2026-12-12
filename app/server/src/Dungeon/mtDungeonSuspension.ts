import { randomBytes } from 'node:crypto';

import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import gameConfig from '../config/game.config.js';

export const MONISL_PRIVATE_SEED_VERSION = 2;

type FightSeed = { atomicPreparationVersion: number | null; fightSeed: string; token: string };

export function hasPrivateMtDungeonFightSeed(attempt: FightSeed): boolean {
	return (
		attempt.atomicPreparationVersion === MONISL_PRIVATE_SEED_VERSION &&
		attempt.fightSeed !== attempt.token &&
		/^[0-9a-f]{64}$/.test(attempt.fightSeed)
	);
}

// Suspension retains the same private-seed format and validation.
export { hasPrivateMtDungeonFightSeed as hasPrivateMonislFightSeed };

export function createMtDungeonFightSeed() {
	return { fightSeed: randomBytes(32).toString('hex'), atomicPreparationVersion: MONISL_PRIVATE_SEED_VERSION };
}

const LEGACY_PUBLIC_FIGHT_SEED_DUNGEONS = new Set(['stepp', 'katak', 'labo']);

export function hasLegacyPublicMtDungeonFightSeed(mapId: string, attempt: FightSeed): boolean {
	return (
		LEGACY_PUBLIC_FIGHT_SEED_DUNGEONS.has(mapId.split('_', 1)[0]!) &&
		attempt.atomicPreparationVersion === null &&
		attempt.fightSeed === attempt.token
	);
}

const MONISL_DUNGEON_IDS = new Set(['mbegin', 'mquetz', 'mcuzco']);

export function isMonislDungeon(mapOrDungeonId: string): boolean {
	return MONISL_DUNGEON_IDS.has(mapOrDungeonId.split('_', 1)[0]!);
}

export function isMtDungeonSuspended(mapOrDungeonId: string): boolean {
	return isMonislDungeon(mapOrDungeonId) && !gameConfig.world.activeFeatures.includes('monisl');
}

/** Use after reading the owner-scoped run, under its existing gameplay lock. */
export function assertMtDungeonAvailable(mapId: string): void {
	if (isMtDungeonSuspended(mapId)) throw new ExpectedError('monisl-disabled', { statusCode: 409 });
}
