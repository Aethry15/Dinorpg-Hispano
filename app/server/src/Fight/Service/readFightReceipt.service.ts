import { MT_GUARDIAN_TRIAL_INDEX } from '@dinorpg/core/models/dungeon/dungeon.guardianTrial.js';
import { isBoundMtFightReceipt, isPlayableFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { findArchivedMtDungeonFight } from '../../Dungeon/Service/mtDungeonFightRecovery.service.js';
import { projectMtDungeonFightResult } from '../../Dungeon/Service/mtDungeonPublicProjection.js';
import { readBoundMtFightReceipt } from '../../Dungeon/Service/mtDungeonStoredFightReceipt.service.js';
import { prisma } from '../../prisma.js';
import type { FightReceiptRecoveryInput } from '../Schema/fight.schema.js';
import { requireStoredFightReceipt } from './fightReceipt.service.js';

function unconfirmed(): never {
	throw new ExpectedError('fightOperationUnconfirmed', { statusCode: 409 });
}

function requireLegacyMtReceipt(value: unknown, dinozId: number, mapId: string): FightResult {
	if (
		!isPlayableFightReceipt(value) ||
		(value.dungeonReturn !== undefined && !isBoundMtFightReceipt(value, dinozId, mapId))
	)
		throw new ExpectedError('fightReceiptReviewRequired', { statusCode: 409 });
	return projectMtDungeonFightResult(value);
}

/** Read an explicitly identified result. This path never starts or repeats settlement. */
export async function readFightReceipt(
	userId: string,
	{ kind, dinozId, operationId }: FightReceiptRecoveryInput
): Promise<FightResult> {
	if (kind === 'ordinary' || kind === 'tower') {
		const receipt = await prisma.directFightReceipt.findUnique({
			where: { operationId, userId, dinozId },
			select: { result: true }
		});
		if (!receipt) unconfirmed();
		const result = receipt.result;
		const tower = result && typeof result === 'object' && 'towerGuardian' in result ? result : null;
		if (kind === 'tower') {
			if (!tower) unconfirmed();
			return requireStoredFightReceipt(tower.towerGuardian);
		}
		if (tower || (result && typeof result === 'object' && 'monislGrotox' in result)) unconfirmed();
		return requireStoredFightReceipt(result);
	}

	const matchesKind = (scenarioIndex: number) =>
		kind === 'guardian' ? scenarioIndex === MT_GUARDIAN_TRIAL_INDEX : scenarioIndex >= 0;
	const receipt = await prisma.mtDungeonFightReceipt.findUnique({
		where: { token: operationId },
		select: {
			attemptId: true,
			token: true,
			runId: true,
			userId: true,
			leaderDinozId: true,
			scenarioIndex: true,
			result: true
		}
	});
	if (receipt) {
		if (receipt.userId !== userId || receipt.leaderDinozId !== dinozId || !matchesKind(receipt.scenarioIndex))
			unconfirmed();
		const bound = await readBoundMtFightReceipt(prisma, receipt);
		if (!bound) throw new ExpectedError('fightReceiptReviewRequired', { statusCode: 409 });
		return projectMtDungeonFightResult(bound);
	}

	const attempt = await prisma.mtDungeonFightAttempt.findUnique({
		where: { token: operationId },
		select: {
			status: true,
			mapId: true,
			scenarioIndex: true,
			result: true,
			run: { select: { userId: true, leaderDinozId: true, leaderDinoz: { select: { userId: true } } } }
		}
	});
	if (attempt) {
		if (
			attempt.run.userId !== userId ||
			attempt.run.leaderDinozId !== dinozId ||
			attempt.run.leaderDinoz.userId !== userId ||
			!matchesKind(attempt.scenarioIndex) ||
			attempt.status !== 'COMPLETED' ||
			attempt.result === null
		)
			unconfirmed();
		return requireLegacyMtReceipt(attempt.result, dinozId, attempt.mapId);
	}

	const archive = await findArchivedMtDungeonFight(prisma, { userId, leaderDinozId: dinozId }, operationId);
	if (!archive || !matchesKind(archive.scenarioIndex) || archive.status !== 'COMPLETED' || archive.result === null)
		unconfirmed();
	return requireLegacyMtReceipt(archive.result, dinozId, archive.mapId);
}
