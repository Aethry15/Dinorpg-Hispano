/** Persistent MT discoveries, deliberately independent from a live MtDungeonRun. */
import { restoreMtDungeonProgress, snapshotMtDungeonProgress } from '@dinorpg/core/models/dungeon/dungeon.progress.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import {
	createMtDungeonSession,
	isValidMtDungeonSession,
	type MtDungeonSession,
	type MtSessionConfiguration
} from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';

import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

function dungeonIdFor(mapId: string): string {
	const match = /^([a-z][a-z0-9]*)_(0|[1-9][0-9]*)$/.exec(mapId);
	if (!match) throw new Error('Invalid MT dungeon stage ID');
	return match[1]!;
}

type DemyomReceipt = { result: Prisma.JsonValue; leaderDinozId: number };

export function provesDemyomVictory({ result, leaderDinozId }: DemyomReceipt): boolean {
	const fight = result as unknown as FightResult | null;
	if (
		fight?.result !== true ||
		fight.dungeonReturn?.mapId !== 'mcuzco_2' ||
		fight.dungeonReturn.leaderDinozId !== leaderDinozId ||
		!Array.isArray(fight.fighters) ||
		!Array.isArray(fight.history)
	)
		return false;
	const boss = fight.fighters.find(fighter => fighter?.type === FighterType.BOSS && fighter.name === 'cuzbos');
	return (
		boss?.attacker === false &&
		Number.isSafeInteger(boss.id) &&
		fight.history.some(step => step?.action === 'death' && step.fighter?.id === boss.id)
	);
}

export async function completedCuzcusScenarios(
	db: Pick<Prisma.TransactionClient, 'monislDungeonCompletion' | 'mtDungeonFightReceipt'>,
	userId: string
): Promise<readonly number[]> {
	const finalMapId = 'mcuzco_2';
	const completion = await db.monislDungeonCompletion.findUnique({
		where: { userId_dungeonId: { userId, dungeonId: 'mcuzco' } },
		select: { finalMapId: true }
	});
	if (completion?.finalMapId === finalMapId) return [0, 1, 2];

	const receipts = await db.mtDungeonFightReceipt.findMany({
		where: {
			userId,
			scenarioIndex: 0,
			AND: [
				{ result: { path: ['dungeonReturn', 'mapId'], equals: finalMapId } },
				{ result: { path: ['result'], equals: true } }
			]
		},
		select: { result: true, leaderDinozId: true }
	});
	return receipts.some(provesDemyomVictory) ? [0] : [];
}

export async function loadMtDungeonProgress(
	identity: MtSessionIdentity,
	mapId: string,
	getConfiguration: (mapId: string) => MtSessionConfiguration
): Promise<unknown | null> {
	const dungeonId = dungeonIdFor(mapId);
	const row = await prisma.mtDungeonProgress.findFirst({
		where: {
			userId: identity.userId,
			leaderDinozId: identity.leaderDinozId,
			dungeonId,
			leaderDinoz: { userId: identity.userId }
		},
		select: { stageStates: true }
	});
	const saved = row?.stageStates ?? null;
	if (dungeonId !== 'mcuzco') return saved;
	const completed = await completedCuzcusScenarios(prisma, identity.userId);
	if (!completed.length) return saved;

	// Preserve the leader's individual exploration. Only the narrative flags
	// backed by account evidence are projected, without settling any reward.
	const cfg = getConfiguration('mcuzco_2');
	let final = createMtDungeonSession(cfg);
	if (saved !== null) {
		try {
			final = restoreMtDungeonProgress(final, saved, getConfiguration);
		} catch {
			// Leave the original checkpoint for the entry validator to reject.
			return saved;
		}
	}
	if (!final.stageStates[cfg.mapId]) final.fog?.fill(0);
	const flags = new Set(final.flags);
	for (const [level, floor] of cfg.map.levels.entries()) {
		for (const { item } of floor.rooms) {
			if (item?.kind === 'IScenario' && completed.includes(item.value))
				flags.add(getMtFlagIndex(cfg.map, level, item.x, item.y));
		}
	}
	return snapshotMtDungeonProgress({ ...final, flags: [...flags].sort((a, b) => a - b) });
}

/** Never overwrite discoveries with a stale or unreadable snapshot. */
export function assertMtDungeonCheckpointCompatible(
	session: MtDungeonSession,
	cfg: MtSessionConfiguration,
	saved: unknown,
	getConfiguration: (mapId: string) => MtSessionConfiguration
): void {
	const snapshot = snapshotMtDungeonProgress(session);
	const validate = (value: unknown) => restoreMtDungeonProgress(createMtDungeonSession(cfg), value, getConfiguration);
	validate(snapshot);
	if (saved !== undefined) {
		for (const [mapId, previous] of Object.entries(validate(saved).stageStates)) {
			const current = snapshot[mapId];
			if (
				!current ||
				previous.keys.some((key, i) => key && !current.keys[i]) ||
				previous.flags.some(flag => !current.flags.includes(flag)) ||
				previous.fog?.some((bits, i) => (bits & (current.fog?.[i] ?? 0)) !== bits)
			)
				throw new Error('Divergent previous checkpoint');
		}
	}
}

/** Call INSIDE the same transaction that removes the live run. */
export async function saveMtDungeonProgress(
	tx: Pick<Prisma.TransactionClient, 'mtDungeonProgress'>,
	identity: MtSessionIdentity,
	run: MtDungeonSession,
	cfg: MtSessionConfiguration
): Promise<void> {
	const dungeonId = dungeonIdFor(run.mapId);
	if (!isValidMtDungeonSession(run, cfg)) throw new Error('Invalid MT run: cannot persist progress');
	const stageStates = snapshotMtDungeonProgress(run) as unknown as Prisma.InputJsonValue;
	await tx.mtDungeonProgress.upsert({
		where: {
			userId_leaderDinozId_dungeonId: {
				userId: identity.userId,
				leaderDinozId: identity.leaderDinozId,
				dungeonId
			}
		},
		create: { userId: identity.userId, leaderDinozId: identity.leaderDinozId, dungeonId, stageStates },
		update: { stageStates }
	});
}
