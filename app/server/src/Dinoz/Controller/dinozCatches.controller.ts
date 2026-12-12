/**
 * This file contains code derived from or adapted from:
 * Eternaltwin DinoRPG
 * Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-be/src/dao/dinozCatchDao.ts
 *
 * Copyright in the original contributions remains with the respective
 * authors and contributors.
 *
 * Modified by DinoRPG Remastered contributors on 2026-03-01.
 * See NOTICE.md and the Git history for provenance and modification details.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { isAuthorizedCaptureSpecies } from '@dinorpg/core/models/monster/captureCatalog.js';
import { type Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';

import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

type CaptureOwner = { dinozId: number; userId: string };
type CaptureTx = Pick<Prisma.TransactionClient, '$queryRaw' | 'dinozCatch'>;

export function isCaptureSpecies(id: unknown): id is Monster {
	return typeof id === 'string' && Object.hasOwn(monsterList, id);
}

/** Keep the owner check and this one write ordered against transfers of the same Dinoz. */
async function writeOwnedCapture<T>(
	owner: CaptureOwner,
	write: (db: CaptureTx) => Promise<T>,
	tx?: CaptureTx
): Promise<T> {
	const operation = async (db: CaptureTx) => {
		const rows = await db.$queryRaw<{ id: number }[]>`
			SELECT "id" FROM "Dinoz"
			WHERE "id" = ${owner.dinozId} AND "userId" = ${owner.userId}::uuid
			FOR UPDATE
		`;
		if (rows.length !== 1) throw new Error('Capture Dinoz is not owned by the fight account');
		return write(db);
	};
	return tx ? operation(tx) : prisma.$transaction(operation);
}

export async function createCatch(owner: CaptureOwner, monsterId: Monster, hp: number, tx?: CaptureTx) {
	if (!isAuthorizedCaptureSpecies(monsterId)) throw new Error('Unregistered capture species');
	return writeOwnedCapture(owner, db => db.dinozCatch.create({ data: { dinozId: owner.dinozId, monsterId, hp } }), tx);
}

export async function updateCatch(owner: CaptureOwner, id: number, hp: number, tx?: CaptureTx) {
	return writeOwnedCapture(
		owner,
		db => db.dinozCatch.update({ where: { id, dinozId: owner.dinozId }, data: { hp } }),
		tx
	);
}

export async function removeCatch(owner: CaptureOwner, id: number, tx?: CaptureTx) {
	return writeOwnedCapture(owner, db => db.dinozCatch.delete({ where: { id, dinozId: owner.dinozId } }), tx);
}
