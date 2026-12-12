/**
 * MT guardian combat uses the current Remastered generator with the XML roster.
 * The archived client provides visual selection, not the historical combat composition.
 */
import { randomUUID } from 'node:crypto';

import {
	assertMtGuardianTrialBinding,
	createMtGuardianTrialIntent,
	MT_GUARDIAN_TRIAL_INDEX
} from '@dinorpg/core/models/dungeon/dungeon.guardianTrial.js';
import type { MtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';
import { getMonsterKeyById, monsterByKey } from '@dinorpg/core/models/monster/monsterKeyMap.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';

import { Prisma } from '../../../../prisma/index.js';
import { getDinozFightDataRequest } from '../../Dinoz/Controller/getDinozFight.controller.js';
import { generateMonsterList } from '../../Fight/Service/fight.service.js';
import { prisma } from '../../prisma.js';
import { assertMtDungeonAvailable, createMtDungeonFightSeed } from '../mtDungeonSuspension.js';
import { canResumeMtDungeonPreparedFight, resolveMtDungeonCombat } from './mtDungeonFightSettlement.service.js';
import { getMtDungeonArchive, mtDungeonDependencies } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

export class MtDungeonGuardianTrialError extends Error {
	constructor(
		public readonly code:
			| 'disabled'
			| 'not-found'
			| 'not-ready'
			| 'stale-revision'
			| 'unknown-monster'
			| 'group-unavailable'
			| 'conflict'
			| 'already-processing'
			| 'review-required'
	) {
		super(`MT guardian trial: ${code}`);
	}
}

function intentFor(session: MtDungeonSession) {
	const archive = getMtDungeonArchive();
	try {
		return createMtGuardianTrialIntent({
			session,
			configuration: archive.configuration(session.mapId),
			definition: archive.definition(session.mapId.slice(0, session.mapId.lastIndexOf('_')))
		});
	} catch {
		throw new MtDungeonGuardianTrialError('not-ready');
	}
}
function knownMonster(key: string): MonsterFiche {
	const monster = (monsterByKey as Readonly<Record<string, MonsterFiche | undefined>>)[key];
	if (!monster || key === 'any') throw new MtDungeonGuardianTrialError('unknown-monster');
	return monster;
}
function wrongAttemptStatus(status: string): MtDungeonGuardianTrialError {
	return new MtDungeonGuardianTrialError(status === 'REVIEW' ? 'review-required' : 'already-processing');
}

/** Read-only and only if the current user owns the validated pending guardian. */
export async function getMtGuardianTrialPreview(identity: MtSessionIdentity) {
	const session = await mtDungeonDependencies().repository.load(identity);
	if (!session) throw new MtDungeonGuardianTrialError('not-found');
	const intent = intentFor(session);
	knownMonster(intent.monsterKeys[0]);
	return {
		mapId: intent.mapId,
		revision: intent.revision,
		monsterKey: intent.monsterKeys[0],
		experimental: true as const,
		note: 'Combat de test Remastered : composition exacte des gardiens MT inconnue.'
	};
}

export async function prepareMtGuardianTrial(identity: MtSessionIdentity, revision: number) {
	if (!Number.isSafeInteger(revision) || revision < 0) throw new MtDungeonGuardianTrialError('stale-revision');
	const deps = mtDungeonDependencies();
	return deps.withLock(identity.userId, async () => {
		const run = await prisma.mtDungeonRun.findFirst({
			where: {
				userId: identity.userId,
				leaderDinozId: identity.leaderDinozId,
				leaderDinoz: { userId: identity.userId }
			}
		});
		if (!run) throw new MtDungeonGuardianTrialError('not-found');
		assertMtDungeonAvailable(run.mapId);
		const session = await deps.repository.load(identity);
		if (!session) throw new MtDungeonGuardianTrialError('not-found');
		if (session.revision !== revision) throw new MtDungeonGuardianTrialError('stale-revision');
		const intent = intentFor(session);
		const old = await prisma.mtDungeonFightAttempt.findUnique({
			where: { runId_revision: { runId: run.id, revision } }
		});
		if (old) {
			if (old.status === 'PREPARED' && !(await canResumeMtDungeonPreparedFight(prisma, intent.mapId, old)))
				throw new MtDungeonGuardianTrialError('review-required');
			if (old.status !== 'PREPARED') throw wrongAttemptStatus(old.status);
			if (
				old.mapId !== intent.mapId ||
				old.scenarioIndex !== MT_GUARDIAN_TRIAL_INDEX ||
				old.pendingJson !== intent.pendingJson ||
				!old.monsterKeys.length ||
				old.monsterKeys.some(
					key =>
						!getMtDungeonArchive()
							.definition(session.mapId.slice(0, session.mapId.lastIndexOf('_')))
							.monsters.includes(key)
				)
			)
				throw new MtDungeonGuardianTrialError('conflict');
			return { token: old.token, revision, monsterKeys: [...old.monsterKeys], experimental: true as const };
		}
		// Generate enemy party using normal Remastered level/power/group rules,
		// limited to the exact MT dungeon XML monster keys.
		const dungeonId = session.mapId.slice(0, session.mapId.lastIndexOf('_'));
		const definition = getMtDungeonArchive().definition(dungeonId);
		const entrance = Object.values(placeListv2).find(place => place.name === definition.enter.place);
		const user = await getDinozFightDataRequest(identity.leaderDinozId, identity.userId);
		const party = user?.dinoz.filter(dinoz => dinoz.id === identity.leaderDinozId || dinoz.life > 0) ?? [];
		const leader = party.find(d => d.id === identity.leaderDinozId);
		// A dungeon battle must never accidentally include an unrelated Dinoz.
		const validParty =
			!!leader && leader.leaderId === null && party.every(d => d.id === leader.id || d.leaderId === leader.id);
		if (
			!entrance ||
			!leader ||
			!validParty ||
			!party.length ||
			party.some(
				d => d.placeId !== entrance.placeId || d.life <= 0 || !d.fight || d.state !== null || d.concentration !== null
			)
		)
			throw new MtDungeonGuardianTrialError('group-unavailable');
		// The original XML can refer to monsters absent from the Remastered fight engine.
		// Never pass unsupported identifiers into generateMonsterList or silently
		// substitute unrelated overworld monsters.
		const supportedKeys = definition.monsters.filter(
			key => key !== 'any' && Object.prototype.hasOwnProperty.call(monsterByKey, key)
		);
		if (!supportedKeys.length) throw new MtDungeonGuardianTrialError('unknown-monster');
		const generated = await generateMonsterList(
			[leader, ...party.filter(d => d.id !== leader.id)],
			entrance.placeId,
			undefined,
			supportedKeys
		);
		const monsterKeys = generated.map(monster => getMonsterKeyById(monster.id));
		if (!monsterKeys.length || monsterKeys.some(key => !key || !definition.monsters.includes(key)))
			throw new MtDungeonGuardianTrialError('unknown-monster');
		const token = randomUUID();
		try {
			await prisma.mtDungeonFightAttempt.create({
				data: {
					token,
					runId: run.id,
					mapId: intent.mapId,
					revision,
					scenarioIndex: MT_GUARDIAN_TRIAL_INDEX,
					pendingJson: intent.pendingJson,
					monsterKeys: monsterKeys as string[],
					...createMtDungeonFightSeed(),
					status: 'PREPARED'
				}
			});
		} catch (error) {
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
				throw new MtDungeonGuardianTrialError('conflict');
			throw error;
		}
		return { token, revision, monsterKeys: monsterKeys as string[], experimental: false as const };
	});
}

/** Resolve the roster selected and stored by guardian preparation. */
export async function resolveMtGuardianTrial(identity: MtSessionIdentity, token: string): Promise<FightResult> {
	return resolveMtDungeonCombat(identity, token, {
		kind: 'guardian',
		error: code => new MtDungeonGuardianTrialError(code),
		encounter(session, attempt) {
			const intent = intentFor(session);
			try {
				assertMtGuardianTrialBinding(session, {
					...intent,
					revision: attempt.revision,
					mapId: attempt.mapId,
					scenarioIndex: MT_GUARDIAN_TRIAL_INDEX,
					pendingJson: attempt.pendingJson,
					monsterKeys: [attempt.monsterKeys[0] ?? '']
				});
			} catch {
				throw new MtDungeonGuardianTrialError('conflict');
			}
			const archive = getMtDungeonArchive();
			const definition = archive.definition(session.mapId.slice(0, session.mapId.lastIndexOf('_')));
			if (
				!attempt.monsterKeys.length ||
				attempt.monsterKeys.length > 24 ||
				attempt.monsterKeys.some(key => !definition.monsters.includes(key))
			)
				throw new MtDungeonGuardianTrialError('unknown-monster');
			return {
				config: archive.configuration(session.mapId),
				placeId: Object.values(placeListv2).find(place => place.name === definition.enter.place)?.placeId,
				monsters: attempt.monsterKeys.map(knownMonster)
			};
		}
	});
}
