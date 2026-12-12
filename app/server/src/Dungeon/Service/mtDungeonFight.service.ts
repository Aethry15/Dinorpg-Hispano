/**
 * MT scenario fights, stage 10. Strictly distinct from the legacy DungeonRun.
 * Only an already-pending IScenario/DSKMonsters encounter may start a battle.
 * Server computes the outcome using Remastered's normal fight engine.
 * The adapter NEVER accepts outcome/monster ids/flags/rewards from HTTP.
 *
 * A shared atomic settlement stores the result independently of the live run.
 */
import { randomUUID } from 'node:crypto';

import { describeMtDungeonPendingEncounter } from '@dinorpg/core/models/dungeon/dungeon.encounter.js';
import { assertMtScenarioFightBinding, mtScenarioFightIntent } from '@dinorpg/core/models/dungeon/dungeon.fight.js';
import type { MtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';

import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { assertMtDungeonAvailable, createMtDungeonFightSeed } from '../mtDungeonSuspension.js';
import { canResumeMtDungeonPreparedFight, resolveMtDungeonCombat } from './mtDungeonFightSettlement.service.js';
import { completedCuzcusScenarios } from './mtDungeonProgress.service.js';
import { getMtDungeonArchive, mtDungeonDependencies } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

export class MtDungeonFightError extends Error {
	constructor(
		public readonly code:
			| 'not-found'
			| 'not-ready'
			| 'stale-revision'
			| 'unsupported-guardian'
			| 'unknown-monster'
			| 'group-unavailable'
			| 'already-processing'
			| 'review-required'
			| 'conflict'
	) {
		super(`MT dungeon fight: ${code}`);
	}
}

const monstersByKey = monsterByKey as Readonly<Record<string, MonsterFiche | undefined>>;

export function resolveScenarioRoster(intent: ReturnType<typeof mtScenarioFightIntent>): MonsterFiche[] {
	const { mapId, scenarioIndex, monsterKeys: keys } = intent;
	if (mapId === 'mcuzco_2' && scenarioIndex === 0) {
		if (keys.length !== 1 || keys[0] !== 'cuzbos') throw new MtDungeonFightError('unknown-monster');
		return [bossList[Boss.DEMYOM_DEFENDER]];
	}
	if (!keys.length || keys.length > 24) throw new MtDungeonFightError('unknown-monster');
	return keys.map(key => {
		if (key === 'any' || !Object.prototype.hasOwnProperty.call(monsterByKey, key))
			throw new MtDungeonFightError('unknown-monster');
		const monster = monstersByKey[key];
		if (!monster) throw new MtDungeonFightError('unknown-monster');
		return monster;
	});
}

function asFightIntent(run: MtDungeonSession) {
	const archive = getMtDungeonArchive();
	const map = archive.configuration(run.mapId);
	const dungeonId = run.mapId.slice(0, run.mapId.lastIndexOf('_'));
	const canonical = archive.definition(dungeonId);
	const encounter = describeMtDungeonPendingEncounter({
		configuration: map,
		session: run,
		definition: canonical,
		localized: canonical,
		languageUsed: 'fr'
	});
	if (encounter?.kind === 'guardian') throw new MtDungeonFightError('unsupported-guardian');
	if (encounter?.kind !== 'scenario-combat') throw new MtDungeonFightError('not-ready');
	const intent = mtScenarioFightIntent(run, encounter);
	const monsters = resolveScenarioRoster(intent);
	return { intent, map, canonical, monsters };
}

function errorForAttemptStatus(status: string): MtDungeonFightError {
	return new MtDungeonFightError(status === 'REVIEW' ? 'review-required' : 'already-processing');
}

/** Idempotent while PREPARED. A server-generated token binds the exact revision. */
export async function prepareMtDungeonFight(identity: MtSessionIdentity, revision: number) {
	if (!Number.isSafeInteger(revision) || revision < 0) throw new MtDungeonFightError('stale-revision');
	return mtDungeonDependencies().withLock(identity.userId, async () => {
		const run = await prisma.mtDungeonRun.findFirst({
			where: {
				userId: identity.userId,
				leaderDinozId: identity.leaderDinozId,
				leaderDinoz: { userId: identity.userId }
			}
		});
		if (!run) throw new MtDungeonFightError('not-found');
		assertMtDungeonAvailable(run.mapId);
		const session = await mtDungeonDependencies().repository.load(identity);
		if (!session) throw new MtDungeonFightError('not-found');
		if (session.revision !== revision) throw new MtDungeonFightError('stale-revision');
		const { intent } = asFightIntent(session);
		if (
			intent.mapId === 'mcuzco_2' &&
			intent.scenarioIndex === 0 &&
			(await completedCuzcusScenarios(prisma, identity.userId)).includes(0)
		)
			throw new MtDungeonFightError('conflict');
		const old = await prisma.mtDungeonFightAttempt.findUnique({
			where: { runId_revision: { runId: run.id, revision } }
		});
		if (old) {
			if (old.status === 'PREPARED' && !(await canResumeMtDungeonPreparedFight(prisma, intent.mapId, old)))
				throw new MtDungeonFightError('review-required');
			if (
				old.status !== 'PREPARED' ||
				old.mapId !== intent.mapId ||
				old.pendingJson !== intent.pendingJson ||
				old.scenarioIndex !== intent.scenarioIndex ||
				JSON.stringify(old.monsterKeys) !== JSON.stringify(intent.monsterKeys)
			)
				throw errorForAttemptStatus(old.status);
			return {
				token: old.token,
				mapId: intent.mapId,
				revision,
				monsterKeys: old.monsterKeys,
				status: 'PREPARED' as const
			};
		}
		const token = randomUUID();
		try {
			await prisma.mtDungeonFightAttempt.create({
				data: {
					token,
					runId: run.id,
					mapId: intent.mapId,
					revision,
					scenarioIndex: intent.scenarioIndex,
					pendingJson: intent.pendingJson,
					monsterKeys: [...intent.monsterKeys],
					...createMtDungeonFightSeed(),
					status: 'PREPARED'
				}
			});
		} catch (error) {
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
				throw new MtDungeonFightError('conflict');
			throw error;
		}
		return { token, mapId: intent.mapId, revision, monsterKeys: [...intent.monsterKeys], status: 'PREPARED' as const };
	});
}

/** Resolve only the original scenario encounter bound to this token. */
export async function resolveMtDungeonFight(identity: MtSessionIdentity, token: string): Promise<FightResult> {
	return resolveMtDungeonCombat(identity, token, {
		kind: 'scenario',
		error: code => new MtDungeonFightError(code),
		encounter(session, attempt) {
			const { intent, map, canonical, monsters } = asFightIntent(session);
			assertMtScenarioFightBinding(session, {
				mapId: attempt.mapId,
				revision: attempt.revision,
				scenarioIndex: attempt.scenarioIndex,
				pendingJson: attempt.pendingJson,
				monsterKeys: attempt.monsterKeys
			});
			if (JSON.stringify(intent.monsterKeys) !== JSON.stringify(attempt.monsterKeys))
				throw new MtDungeonFightError('conflict');
			return {
				config: map,
				placeId: Object.values(placeListv2).find(place => place.name === canonical.enter.place)?.placeId,
				// The combat renderer treats an empty display as a sprite ID. Supply
				// the archived frame for Quetzaco without changing the shared species.
				monsters:
					map.mapId === 'mquetz_0'
						? monsters.map(monster => (monster.name === 'singmu' ? { ...monster, display: 'singmu' } : monster))
						: monsters
			};
		}
	});
}
