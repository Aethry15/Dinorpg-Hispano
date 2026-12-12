import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { readMonislGoldDefinition } from '../../../src/Dungeon/Service/monislDungeonGold.service.js';
import { MtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonArchive.service.js';
import { prisma } from '../../../src/prisma.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestDinoz } from '../../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const archive = new MtDungeonArchive();
const dungeonId = 'mcuzco';
const definitionHash = readMonislGoldDefinition(dungeonId, archive).previous!.definitionHash;

const account = (userId: string) => ({ userId, dungeonId });
const reserve = (userId: string) => ({ ...account(userId), totalGold: 350000, algorithmVersion: 1, definitionHash });
const deposit = (userId: string) => ({ ...account(userId), mapId: 'mcuzco_0', level: 0, x: 1, y: 2, amount: 350000 });
const chest = (userId: string) => ({ ...account(userId), mapId: 'mcuzco_0', scenarioIndex: 0 });
const completion = (userId: string) => ({ ...account(userId), finalMapId: 'mcuzco_2' });

async function snapshot(userId: string) {
	const where = account(userId);
	return {
		reserve: await prisma.monislDungeonGoldReserve.findUnique({ where: { userId_dungeonId: where } }),
		// Read timestamps directly: Prisma JSON relation joins can shift TIMESTAMPTZ values.
		deposits: await prisma.monislDungeonGoldDeposit.findMany({ where }),
		chests: await prisma.monislDungeonChestClaim.findMany({ where }),
		completion: await prisma.monislDungeonCompletion.findUnique({ where: { userId_dungeonId: where } })
	};
}

describe('J7.3-A Island dungeon persistence', () => {
	beforeEach(cleanDatabase);
	afterAll(async () => prisma.$disconnect());

	it.each(['mbegin', 'mquetz', 'mcuzco'])(
		'enforces both sets of bounds and their source hashes for %s',
		async dungeonId => {
			const { id: userId } = await createTestUser();
			const where = { userId_dungeonId: { userId, dungeonId } };
			const current = readMonislGoldDefinition(dungeonId, archive);
			const previous = current.previous!;
			const data = { ...reserve(userId), dungeonId, totalGold: previous.min, definitionHash: previous.definitionHash };
			expect(await prisma.monislDungeonGoldReserve.create({ data })).toMatchObject(data);
			const update = (totalGold: number, definitionHash: string) =>
				prisma.monislDungeonGoldReserve.update({ where, data: { totalGold, definitionHash } });
			for (const [bounds, other] of [
				[previous, current],
				[current, previous]
			] as const) {
				for (const totalGold of [bounds.min, bounds.max]) {
					expect(await update(totalGold, bounds.definitionHash)).toMatchObject({
						totalGold,
						definitionHash: bounds.definitionHash
					});
				}
				for (const [totalGold, hash] of [
					[bounds.min - 1, bounds.definitionHash],
					[bounds.max + 1, bounds.definitionHash],
					[bounds.min, other.definitionHash],
					[bounds.min, '1'.repeat(64)]
				] as const) {
					await expect(update(totalGold, hash)).rejects.toThrow('MonislDungeonGoldReserve_totalGold_check');
				}
			}
		}
	);

	it('persists a versioned allocation, claims and completion independently', async () => {
		const { id: userId } = await createTestUser();
		const { amount, level, mapId, x, y } = deposit(userId);
		await prisma.monislDungeonGoldReserve.create({
			data: { ...reserve(userId), deposits: { create: { amount, level, mapId, x, y } } }
		});
		const where = { userId_dungeonId_mapId_level_x_y: { ...account(userId), mapId, level, x, y } };
		expect(await prisma.monislDungeonGoldDeposit.findUniqueOrThrow({ where })).toMatchObject({ claimedAt: null });
		const claimedAt = new Date('2026-12-04T12:00:00Z');
		await prisma.monislDungeonGoldDeposit.update({ where, data: { claimedAt } });
		await prisma.monislDungeonChestClaim.create({ data: chest(userId) });
		await prisma.monislDungeonCompletion.create({ data: completion(userId) });
		expect(await snapshot(userId)).toMatchObject({
			reserve: reserve(userId),
			deposits: [{ ...deposit(userId), claimedAt }],
			chests: [{ ...chest(userId), claimedAt: expect.any(Date) }],
			completion: { ...completion(userId), completedAt: expect.any(Date) }
		});
		expect(await prisma.mtDungeonGoldPool.count()).toBe(0);
	});

	it('enforces independent composite keys for reserves, deposits, chests and completion', async () => {
		const { id: userId } = await createTestUser();
		await prisma.monislDungeonGoldReserve.create({ data: reserve(userId) });
		await prisma.monislDungeonGoldDeposit.create({ data: deposit(userId) });
		await prisma.monislDungeonChestClaim.create({ data: chest(userId) });
		await prisma.monislDungeonCompletion.create({ data: completion(userId) });

		await expect(prisma.monislDungeonGoldReserve.create({ data: reserve(userId) })).rejects.toMatchObject({
			code: 'P2002'
		});
		await expect(prisma.monislDungeonGoldDeposit.create({ data: deposit(userId) })).rejects.toMatchObject({
			code: 'P2002'
		});
		await expect(prisma.monislDungeonChestClaim.create({ data: chest(userId) })).rejects.toMatchObject({
			code: 'P2002'
		});
		await expect(prisma.monislDungeonCompletion.create({ data: completion(userId) })).rejects.toMatchObject({
			code: 'P2002'
		});

		await prisma.monislDungeonGoldDeposit.create({ data: { ...deposit(userId), amount: 0, level: 1 } });
		await prisma.monislDungeonChestClaim.create({ data: { ...chest(userId), mapId: 'mcuzco_1' } });
		expect(await prisma.monislDungeonGoldDeposit.count()).toBe(2);
		expect(await prisma.monislDungeonChestClaim.count()).toBe(2);
	});

	it('requires the owner and a reserve belonging to the same account and dungeon', async () => {
		const { id: owner } = await createTestUser();
		const { id: other } = await createTestUser();
		const missing = randomUUID();
		await prisma.monislDungeonGoldReserve.create({ data: reserve(owner) });
		await expect(prisma.monislDungeonGoldReserve.create({ data: reserve(missing) })).rejects.toMatchObject({
			code: 'P2003'
		});
		await expect(prisma.monislDungeonChestClaim.create({ data: chest(missing) })).rejects.toMatchObject({
			code: 'P2003'
		});
		await expect(prisma.monislDungeonCompletion.create({ data: completion(missing) })).rejects.toMatchObject({
			code: 'P2003'
		});
		await expect(prisma.monislDungeonGoldDeposit.create({ data: deposit(other) })).rejects.toMatchObject({
			code: 'P2003'
		});
		await expect(
			prisma.monislDungeonGoldDeposit.create({ data: { ...deposit(owner), dungeonId: 'mbegin', mapId: 'mbegin_0' } })
		).rejects.toMatchObject({ code: 'P2003' });
	});

	it('rejects invalid provenance, maps and claims and rolls back a failed nested allocation', async () => {
		const { id: userId } = await createTestUser();
		await expect(
			prisma.monislDungeonGoldReserve.create({ data: { ...reserve(userId), algorithmVersion: 0 } })
		).rejects.toThrow('MonislDungeonGoldReserve_algorithmVersion_check');
		await expect(
			prisma.monislDungeonGoldReserve.create({ data: { ...reserve(userId), definitionHash: 'not-a-hash' } })
		).rejects.toThrow('MonislDungeonGoldReserve_definitionHash_check');
		await expect(
			prisma.monislDungeonGoldReserve.create({ data: { ...reserve(userId), dungeonId: 'stepp' } })
		).rejects.toThrow('MonislDungeonGoldReserve_totalGold_check');
		await expect(
			prisma.monislDungeonGoldReserve.create({
				data: {
					...reserve(userId),
					deposits: { create: { mapId: 'mcuzco_0', level: 0, x: 1, y: 2, amount: -1 } }
				}
			})
		).rejects.toThrow('MonislDungeonGoldDeposit_amount_check');
		expect(await prisma.monislDungeonGoldReserve.count()).toBe(0);
		expect(await prisma.monislDungeonGoldDeposit.count()).toBe(0);
		await prisma.monislDungeonGoldReserve.create({ data: reserve(userId) });
		await expect(
			prisma.monislDungeonGoldDeposit.create({ data: { ...deposit(userId), mapId: 'mcuzco_01' } })
		).rejects.toThrow('MonislDungeonGoldDeposit_mapId_check');
		await expect(prisma.monislDungeonGoldDeposit.create({ data: { ...deposit(userId), x: -1 } })).rejects.toThrow(
			'MonislDungeonGoldDeposit_tile_check'
		);
		await expect(
			prisma.monislDungeonChestClaim.create({ data: { ...chest(userId), scenarioIndex: -1 } })
		).rejects.toThrow('MonislDungeonChestClaim_scenarioIndex_check');
		await expect(
			prisma.monislDungeonCompletion.create({ data: { ...completion(userId), finalMapId: 'mquetz_0' } })
		).rejects.toThrow('MonislDungeonCompletion_finalMapId_check');
	});

	it('preserves the owner’s ledgers after Dinoz transfer and deletion and isolates the recipient’s claims', async () => {
		const { id: owner } = await createTestUser();
		const { id: recipient } = await createTestUser();
		const leader = await createTestDinoz({ userId: owner });
		await prisma.monislDungeonGoldReserve.create({ data: reserve(owner) });
		await prisma.monislDungeonGoldDeposit.create({ data: { ...deposit(owner), claimedAt: new Date() } });
		await prisma.monislDungeonChestClaim.create({ data: chest(owner) });
		await prisma.monislDungeonCompletion.create({ data: completion(owner) });
		const recorded = await snapshot(owner);

		await prisma.dinoz.update({ where: { id: leader.id }, data: { userId: recipient } });
		expect(await snapshot(owner)).toEqual(recorded);
		expect(await snapshot(recipient)).toEqual({ reserve: null, deposits: [], chests: [], completion: null });
		await prisma.monislDungeonGoldReserve.create({ data: { ...reserve(recipient), totalGold: 560000 } });
		await prisma.monislDungeonGoldDeposit.create({ data: { ...deposit(recipient), amount: 560000 } });
		await prisma.monislDungeonChestClaim.create({ data: chest(recipient) });
		await prisma.monislDungeonCompletion.create({ data: completion(recipient) });
		const ownClaims = await snapshot(recipient);

		await prisma.dinoz.delete({ where: { id: leader.id } });
		expect(await snapshot(owner)).toEqual(recorded);
		expect(await snapshot(recipient)).toEqual(ownClaims);
		expect(ownClaims.deposits[0]).toMatchObject({ claimedAt: null });
	});
});
