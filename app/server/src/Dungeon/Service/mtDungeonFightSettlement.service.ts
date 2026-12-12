import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { MT_GUARDIAN_TRIAL_INDEX } from '@dinorpg/core/models/dungeon/dungeon.guardianTrial.js';
import {
	type MtDungeonSession,
	type MtSessionConfiguration,
	settleMtDungeonInteraction
} from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { isBoundMtFightReceipt, isPlayableFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import type { MonsterFiche } from '@dinorpg/core/models/monster/monsterFiche.js';

import { type MtDungeonFightAttempt, Prisma } from '../../../../prisma/index.js';
import { getDinozFightDataRequest } from '../../Dinoz/Controller/getDinozFight.controller.js';
import { calculateFightVsMonsters, rewardFightVsMonstersTx } from '../../Fight/Service/fight.service.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import {
	assertMtDungeonAvailable,
	hasLegacyPublicMtDungeonFightSeed,
	hasPrivateMtDungeonFightSeed,
	isMonislDungeon
} from '../mtDungeonSuspension.js';
import { mtDungeonRunData, readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { detachDeadMtDungeonFollowers, mtDungeonLeaderIsDead } from './mtDungeonCasualties.service.js';
import { isWipedMtDungeonParty } from './mtDungeonDefeat.service.js';
import { findArchivedMtDungeonFight } from './mtDungeonFightRecovery.service.js';
import { completedCuzcusScenarios, saveMtDungeonProgress } from './mtDungeonProgress.service.js';
import { hasUncertainMtDungeonRelease } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';
import { readBoundMtFightReceipt } from './mtDungeonStoredFightReceipt.service.js';

type SettlementError = 'not-found' | 'review-required' | 'already-processing' | 'group-unavailable' | 'conflict';

type Encounter = {
	config: MtSessionConfiguration;
	placeId: PlaceEnum | undefined;
	monsters: MonsterFiche[];
};

type Resolver = {
	kind: 'guardian' | 'scenario';
	encounter: (session: MtDungeonSession, attempt: MtDungeonFightAttempt) => Encounter;
	error: (code: SettlementError) => Error;
};

function belongsToKind(scenarioIndex: number, kind: Resolver['kind']): boolean {
	return kind === 'guardian' ? scenarioIndex === MT_GUARDIAN_TRIAL_INDEX : scenarioIndex >= 0;
}

/** Use under the existing account lock. A result on a PREPARED row requires individual review. */
export async function canResumeMtDungeonPreparedFight(
	db: Pick<Prisma.TransactionClient, 'mtDungeonFightAttempt'>,
	mapId: string,
	attempt: MtDungeonFightAttempt
): Promise<boolean> {
	if (isMonislDungeon(mapId)) return hasPrivateMtDungeonFightSeed(attempt);
	if (
		attempt.result !== null ||
		(!hasPrivateMtDungeonFightSeed(attempt) && !hasLegacyPublicMtDungeonFightSeed(mapId, attempt))
	)
		return false;

	// Prisma reads SQL NULL and JSON null as null. Only an empty result column is valid here.
	return (
		(await db.mtDungeonFightAttempt.findUnique({
			where: { id: attempt.id, result: { equals: Prisma.DbNull } },
			select: { id: true }
		})) !== null
	);
}

/** Retry only a confirmed serialization rollback. A retried transaction checks the receipt first. */
export async function resolveMtDungeonCombat(
	identity: MtSessionIdentity,
	token: string,
	resolver: Resolver
): Promise<FightResult> {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
		throw resolver.error('not-found');
	}
	// PostgreSQL can take the serializable snapshot while waiting for the account lock.
	for (let retry = 0; ; retry++) {
		try {
			return await withUserGameplayTransaction(identity.userId, tx => settleAttempt(tx, identity, token, resolver), {
				isolationLevel: Prisma.TransactionIsolationLevel.Serializable
			});
		} catch (error) {
			if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034') throw error;
			if (retry >= 2) throw resolver.error('conflict');
		}
	}
}

async function settleAttempt(
	tx: Prisma.TransactionClient,
	identity: MtSessionIdentity,
	token: string,
	{ kind, encounter, error }: Resolver
): Promise<FightResult> {
	const receipt = await tx.mtDungeonFightReceipt.findUnique({ where: { token } });
	if (receipt) {
		if (
			receipt.userId !== identity.userId ||
			receipt.leaderDinozId !== identity.leaderDinozId ||
			!belongsToKind(receipt.scenarioIndex, kind)
		)
			throw error('not-found');
		// A sale transfers the Dinoz, never the historical owner's receipt.
		const result = await readBoundMtFightReceipt(tx, receipt);
		if (!result) throw error('review-required');
		return result;
	}

	const attempt = await tx.mtDungeonFightAttempt.findUnique({
		where: { token },
		include: { run: { include: { leaderDinoz: { select: { userId: true } } } } }
	});
	if (!attempt) {
		const archived = await findArchivedMtDungeonFight(tx, identity, token);
		if (!archived || !belongsToKind(archived.scenarioIndex, kind)) throw error('not-found');
		if (
			archived.status !== 'COMPLETED' ||
			!isPlayableFightReceipt(archived.result) ||
			(archived.result.dungeonReturn !== undefined &&
				!isBoundMtFightReceipt(archived.result, identity.leaderDinozId, archived.mapId))
		)
			throw error('review-required');
		return archived.result;
	}
	if (
		attempt.run.userId !== identity.userId ||
		attempt.run.leaderDinozId !== identity.leaderDinozId ||
		attempt.run.leaderDinoz.userId !== identity.userId ||
		!belongsToKind(attempt.scenarioIndex, kind)
	)
		throw error('not-found');
	// Legacy results are still readable while the original attempt exists.
	if (attempt.status === 'COMPLETED') {
		if (
			!isPlayableFightReceipt(attempt.result) ||
			(attempt.result.dungeonReturn !== undefined &&
				!isBoundMtFightReceipt(attempt.result, identity.leaderDinozId, attempt.mapId))
		)
			throw error('review-required');
		return attempt.result;
	}
	if (attempt.status !== 'PREPARED') {
		throw error(attempt.status === 'REVIEW' ? 'review-required' : 'already-processing');
	}

	assertMtDungeonAvailable(attempt.run.mapId);
	if (!(await canResumeMtDungeonPreparedFight(tx, attempt.run.mapId, attempt))) throw error('review-required');
	const session = readMtDungeonRunSession(attempt.run);
	if (session.revision !== attempt.revision || session.mapId !== attempt.mapId) throw error('conflict');
	if (await hasUncertainMtDungeonRelease(tx, identity.userId, session.mapId.slice(0, session.mapId.lastIndexOf('_'))))
		throw error('review-required');
	const { config, placeId, monsters } = encounter(session, attempt);
	const isDemyomEncounter = config.mapId === 'mcuzco_2' && attempt.scenarioIndex === 0;
	if (isDemyomEncounter && (await completedCuzcusScenarios(tx, identity.userId)).includes(0)) throw error('conflict');
	const user = await getDinozFightDataRequest(identity.leaderDinozId, identity.userId, tx);
	const leader = user?.dinoz.find(dinoz => dinoz.id === identity.leaderDinozId);
	const followers = user?.dinoz.filter(dinoz => dinoz.id !== identity.leaderDinozId && dinoz.life > 0) ?? [];
	if (!user || !leader || leader.leaderId !== null || placeId === undefined) throw error('group-unavailable');
	const squad = [leader, ...followers];
	if (
		squad.some(
			dinoz =>
				dinoz.userId !== identity.userId ||
				dinoz.placeId !== placeId ||
				dinoz.life <= 0 ||
				dinoz.state !== null ||
				dinoz.canRename ||
				!dinoz.fight ||
				dinoz.concentration !== null ||
				(dinoz.id !== leader.id && dinoz.leaderId !== leader.id)
		)
	)
		throw error('group-unavailable');

	const claim = await tx.mtDungeonFightAttempt.updateMany({
		where: { id: attempt.id, status: 'PREPARED' },
		data: { status: 'PROCESSING' }
	});
	if (claim.count !== 1) throw error('already-processing');

	// Pre-existing casualties are excluded from the squad and removed only on a committed settlement.
	await detachDeadMtDungeonFollowers(tx, identity);
	const fight = calculateFightVsMonsters(squad, user, placeId, monsters, attempt.fightSeed, undefined, {
		privateFightSeed: true
	});
	const reward = await rewardFightVsMonstersTx(tx, squad, monsters, fight, placeId, user, {
		disableGoldReward: true,
		disableMonsterHuntReward: true,
		privateFightSeed: true
	});
	const settled = settleMtDungeonInteraction(config, session, reward.result);
	const result: FightResult = {
		...reward,
		dungeonReturn: { leaderDinozId: identity.leaderDinozId, mapId: session.mapId }
	};
	const stored = JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue;

	const participantIds = squad.map(dinoz => dinoz.id);
	const consumed = await tx.dinoz.updateMany({
		where: { userId: identity.userId, id: { in: participantIds }, fight: true },
		data: { fight: false }
	});
	if (consumed.count !== squad.length) throw error('conflict');

	const evacuate = (await isWipedMtDungeonParty(tx, identity)) || (await mtDungeonLeaderIsDead(tx, identity));
	const where = { id: attempt.runId, ...identity, revision: session.revision };
	if (evacuate) {
		const uncertain = await tx.mtDungeonFightAttempt.count({
			where: { runId: attempt.runId, id: { not: attempt.id }, status: { in: ['PROCESSING', 'REVIEW'] } }
		});
		if (uncertain) throw error('review-required');
		await saveMtDungeonProgress(tx, identity, settled, config);
	} else {
		await detachDeadMtDungeonFollowers(tx, identity);
		const updated = await tx.mtDungeonRun.updateMany({ where, data: mtDungeonRunData(settled) });
		if (updated.count !== 1) throw error('conflict');
	}

	// The original combat squad still includes casualties and Dinoz who left the fight.
	if (isDemyomEncounter && reward.result) {
		const cursed = await tx.dinozStatus.count({
			where: {
				statusId: DinozStatusId.CUSCOUZ_MALEDICTION,
				dinozId: { in: participantIds },
				dinoz: { userId: identity.userId }
			}
		});
		if (cursed !== participantIds.length) throw error('review-required');
	}

	await tx.mtDungeonFightReceipt.create({
		data: {
			attemptId: attempt.id,
			token: attempt.token,
			...identity,
			runId: attempt.runId,
			scenarioIndex: attempt.scenarioIndex,
			result: stored
		}
	});
	if (evacuate) {
		const removed = await tx.mtDungeonRun.deleteMany({ where });
		if (removed.count !== 1) throw error('conflict');
	} else {
		await tx.mtDungeonFightAttempt.update({ where: { id: attempt.id }, data: { status: 'COMPLETED' } });
	}
	return stored as unknown as FightResult;
}
