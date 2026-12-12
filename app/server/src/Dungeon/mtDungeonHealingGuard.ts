/** MT dungeon healing guard. Heal items work only on a still-active IHeal tile.
 * Resting and resurrection remain forbidden in an active dungeon. */
import { isActiveMtHealZone } from '@dinorpg/core/models/dungeon/dungeon.healZone.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../prisma/index.js';
import { prisma } from '../prisma.js';
import { getActiveMtDungeonRuns } from './mtDungeonMembership.js';
import { assertMtDungeonAvailable } from './mtDungeonSuspension.js';
import { getMtDungeonArchive } from './Service/mtDungeonRuntime.service.js';

export async function assertNoMtDungeonHealing(
	userId: string,
	dinozId: number,
	db: Pick<Prisma.TransactionClient, 'dinoz' | 'mtDungeonRun'> = prisma,
	allowHealingItemsOnActiveZone = false
): Promise<void> {
	const runs = await getActiveMtDungeonRuns(userId, [dinozId], db);
	const active = runs[0];
	if (!active) return;
	if (allowHealingItemsOnActiveZone) {
		for (const run of runs) assertMtDungeonAvailable(run.mapId);
	}
	if (
		allowHealingItemsOnActiveZone &&
		runs.length === 1 &&
		active.userId === userId &&
		active.leaderDinoz.userId === userId &&
		active.leaderDinoz.leaderId === null &&
		!active.locked &&
		active.pending === null
	) {
		// All coordinates and flags are server-owned. A forged profile request
		// cannot choose a healing tile or reactivate a used zone.
		try {
			const cfg = getMtDungeonArchive().configuration(active.mapId);
			if (isActiveMtHealZone(cfg.map, { x: active.x, y: active.y, l: active.l }, active.flags)) return;
		} catch {
			// Fail closed for malformed/unknown dungeon data.
		}
	}
	throw new ExpectedError('dungeonHealingBlocked', { statusCode: 403 });
}
