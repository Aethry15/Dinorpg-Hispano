import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../prisma/index.js';
import { prisma } from '../prisma.js';

type MembershipReader = Pick<Prisma.TransactionClient, 'dinoz' | 'mtDungeonRun'>;

/** Caller holds the gameplay lock for the owner while checking and performing an exterior action. */
export async function getActiveMtDungeonRuns(
	userId: string,
	dinozIds: readonly number[],
	db: MembershipReader = prisma
) {
	const owned = await db.dinoz.findMany({
		where: { id: { in: [...dinozIds] }, userId },
		select: { id: true, leaderId: true }
	});
	if (!owned.length) return [];
	const anchors = [
		...new Set(owned.flatMap(member => (member.leaderId === null ? [member.id] : [member.id, member.leaderId])))
	];
	return db.mtDungeonRun.findMany({
		where: {
			OR: [
				{ leaderDinozId: { in: anchors } },
				// A former leader can now be a follower, while its run still points at the old ID.
				{ leaderDinoz: { leaderId: { in: anchors } } }
			]
		},
		select: {
			userId: true,
			leaderDinozId: true,
			leaderDinoz: { select: { userId: true, leaderId: true } },
			mapId: true,
			x: true,
			y: true,
			l: true,
			flags: true,
			locked: true,
			pending: true
		}
	});
}

export async function assertNoActiveMtDungeon(
	userId: string,
	dinozIds: readonly number[],
	db: MembershipReader = prisma,
	code = 'dungeonActionBlocked',
	statusCode = 409
): Promise<void> {
	if ((await getActiveMtDungeonRuns(userId, dinozIds, db)).length) throw new ExpectedError(code, { statusCode });
}
