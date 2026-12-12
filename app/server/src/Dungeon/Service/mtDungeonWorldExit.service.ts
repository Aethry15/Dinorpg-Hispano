/** The authoritative exterior exit. No prize or narrative transition is awarded here. */
import { isMtDungeonBlockUnlocked } from '@dinorpg/core/models/dungeon/dungeon.blocks.js';
import { normalizeMtDungeonLanguage } from '@dinorpg/core/models/dungeon/dungeon.catalog.js';
import { getMtFlagIndex } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import type { MtDungeonSession, MtSessionConfiguration } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import { MtDungeonWorldExitError, planMtDungeonWorldExit } from '@dinorpg/core/models/dungeon/dungeon.worldExit.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { assertMtDungeonAvailable, isMonislDungeon } from '../mtDungeonSuspension.js';
import { readMtDungeonRunSession } from '../Repository/prismaMtDungeonRun.repository.js';
import { hasUnverifiedMtDungeonExitCombat } from './mtDungeonIntegrity.service.js';
import { getMonislDungeonSettlementParty } from './mtDungeonMonislSettlementGuards.js';
import { assertMtDungeonCheckpointCompatible, saveMtDungeonProgress } from './mtDungeonProgress.service.js';
import { getMtDungeonArchive, mtDungeonDependencies } from './mtDungeonRuntime.service.js';
import type { MtSessionIdentity } from './mtDungeonSession.service.js';

export class MtDungeonWorldExitSettlementError extends Error {
	constructor(public readonly code: 'not-found' | 'conflict' | 'pending-attempt' | 'invalid-party' | 'unknown-place') {
		super('MT dungeon world exit: ' + code);
		this.name = 'MtDungeonWorldExitSettlementError';
	}
}

const reject = (code: string) => new ExpectedError(code, { statusCode: 409 });

function assertQuetzacoFinalFlags(cfg: MtSessionConfiguration, session: MtDungeonSession) {
	const blocks = cfg.blockRules;
	if (
		!blocks?.length ||
		blocks.some(({ scenarioIndex }) => !isMtDungeonBlockUnlocked(blocks, scenarioIndex, session.flags)) ||
		cfg.map.levels.some(floor => floor.rooms.some(({ item }) => item?.kind === 'IKey' && !session.keys[item.value]))
	)
		throw reject('completion-requirements');
}

function assertCuscozFinalFlags(cfg: MtSessionConfiguration, session: MtDungeonSession) {
	// mcuzco_2 scenarios 0, 1 and 2 are the defender, tablet and last passage.
	const missing = new Set([0, 1, 2]);
	for (const [level, floor] of cfg.map.levels.entries()) {
		for (const { item } of floor.rooms) {
			if (item?.kind === 'IScenario' && session.flags.includes(getMtFlagIndex(cfg.map, level, item.x, item.y)))
				missing.delete(item.value);
		}
	}
	if (cfg.mapId !== 'mcuzco_2' || missing.size !== 0 || !isMtDungeonBlockUnlocked(cfg.blockRules, 2, session.flags))
		throw reject('completion-requirements');
}

/** Revalidate the exit inside the settlement transaction, while holding the account gameplay lock. */
export async function completeMtDungeonWorldExit(
	identity: MtSessionIdentity,
	expectedRevision: number,
	language: unknown
): Promise<{
	kind: 'return' | 'complete';
	placeId: number;
	text: string;
	languageUsed: string;
}> {
	if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
		throw new MtDungeonWorldExitSettlementError('conflict');
	const deps = mtDungeonDependencies();
	return deps.withLock(identity.userId, async () => {
		const archive = getMtDungeonArchive();
		try {
			return await prisma.$transaction(
				async tx => {
					const run = await tx.mtDungeonRun.findFirst({
						where: { ...identity, leaderDinoz: { userId: identity.userId } }
					});
					if (!run) throw new MtDungeonWorldExitSettlementError('not-found');
					assertMtDungeonAvailable(run.mapId);
					if (run.revision !== expectedRevision) throw new MtDungeonWorldExitSettlementError('conflict');

					const session = readMtDungeonRunSession(run);
					const cfg = archive.configuration(session.mapId);
					const dungeonId = session.mapId.slice(0, session.mapId.lastIndexOf('_'));
					const original = archive.definition(dungeonId);
					const plan = planMtDungeonWorldExit(original, cfg, session);
					const destination = Object.values(placeListv2).find(place => place.name === plan.destinationPlaceKey);
					if (!destination) throw new MtDungeonWorldExitSettlementError('unknown-place');
					const translated = archive.localizedDefinition(plan.dungeonId, normalizeMtDungeonLanguage(language));
					if (
						await tx.mtDungeonFightAttempt.count({
							where: { runId: run.id, status: { in: ['PREPARED', 'PROCESSING', 'REVIEW'] } }
						})
					)
						throw new MtDungeonWorldExitSettlementError('pending-attempt');

					const monisl = isMonislDungeon(session.mapId);
					const complete = monisl && plan.kind === 'complete';
					let memberIds: number[];
					if (monisl) {
						const { members, leader } = await getMonislDungeonSettlementParty(
							tx,
							identity,
							run.id,
							original.enter.place
						);
						if (complete && leader.life <= 0) throw reject('party-defeated');
						memberIds = members.map(member => member.id);
					} else {
						const members = await tx.dinoz.findMany({
							where: {
								userId: identity.userId,
								OR: [{ id: identity.leaderDinozId }, { leaderId: identity.leaderDinozId }]
							},
							select: { id: true, leaderId: true }
						});
						if (!members.some(member => member.id === identity.leaderDinozId && member.leaderId === null))
							throw new MtDungeonWorldExitSettlementError('invalid-party');
						memberIds = members.map(member => member.id);
					}

					if (complete) {
						if (dungeonId === 'mquetz') assertQuetzacoFinalFlags(cfg, session);
						if (dungeonId === 'mcuzco') assertCuscozFinalFlags(cfg, session);
						if (await hasUnverifiedMtDungeonExitCombat(tx, run)) throw reject('completion-review-required');
						const saved = await tx.mtDungeonProgress.findUnique({
							where: { userId_leaderDinozId_dungeonId: { ...identity, dungeonId } },
							select: { stageStates: true }
						});
						try {
							assertMtDungeonCheckpointCompatible(session, cfg, saved?.stageStates, mapId =>
								archive.configuration(mapId)
							);
						} catch {
							throw reject('completion-review-required');
						}
					}

					await saveMtDungeonProgress(tx, identity, session, cfg);
					if (complete) {
						await tx.monislDungeonCompletion.createMany({
							data: [{ userId: identity.userId, dungeonId, finalMapId: session.mapId }],
							skipDuplicates: true
						});
					}
					const moved = await tx.dinoz.updateMany({
						where: { userId: identity.userId, id: { in: memberIds } },
						data: { placeId: destination.placeId }
					});
					if (moved.count !== memberIds.length) throw new MtDungeonWorldExitSettlementError('invalid-party');
					const removed = await tx.mtDungeonRun.deleteMany({
						where: { id: run.id, ...identity, mapId: session.mapId, revision: expectedRevision }
					});
					if (removed.count !== 1) throw new MtDungeonWorldExitSettlementError('conflict');
					return {
						kind: plan.kind,
						placeId: destination.placeId,
						text: translated.definition.exit.text,
						languageUsed: translated.languageUsed
					};
				},
				{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
			);
		} catch (error) {
			if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2002' || error.code === 'P2034'))
				throw new MtDungeonWorldExitSettlementError('conflict');
			throw error;
		}
	});
}

export { MtDungeonWorldExitError };
