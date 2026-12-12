import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import {
	generateMonislGoldAllocation,
	getOrCreateMonislGoldReserveTx
} from '../../../src/Dungeon/Service/monislDungeonGold.service.js';
import { MtDungeonArchive } from '../../../src/Dungeon/Service/mtDungeonArchive.service.js';
import { prisma } from '../../../src/prisma.js';
import { withUserGameplayTransaction } from '../../../src/utils/database/userGameplayLock.js';
import { cleanDatabase } from '../../helpers/database.js';
import { createTestUser } from '../../helpers/factories/user.factory.js';

const low = (min: number) => min;
const noRandom = (): never => {
	throw new Error('an existing reserve must not draw random values');
};
const dungeonId = 'mbegin';

describe('J7.3-B transactional gold allocation', () => {
	beforeEach(cleanDatabase);
	afterAll(async () => prisma.$disconnect());

	it('persists every deposit once, leaves the wallet alone and preserves the claimed instant on read', async () => {
		const { id: userId } = await createTestUser();
		const where = { userId, dungeonId };
		const walletBefore = await prisma.userWallet.findMany({ where: { userId }, orderBy: { type: 'asc' } });
		const expected = generateMonislGoldAllocation(dungeonId, low);
		const { reserve, deposits } = await withUserGameplayTransaction(userId, tx =>
			getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, low)
		);
		expect(reserve).toMatchObject({
			userId,
			dungeonId,
			totalGold: expected.totalGold,
			algorithmVersion: expected.algorithmVersion,
			definitionHash: expected.definitionHash,
			createdAt: expect.any(Date)
		});
		expect(deposits).toEqual(expected.deposits.map(deposit => ({ ...deposit, userId, dungeonId, claimedAt: null })));
		expect(await prisma.monislDungeonGoldReserve.count({ where })).toBe(1);
		expect(await prisma.monislDungeonGoldDeposit.count({ where })).toBe(4);

		// Test fixture only. The generator has no path that claims a deposit.
		const { mapId, level, x, y } = deposits[0]!;
		const instant = new Date('2026-12-04T12:34:56.789Z');
		await prisma.monislDungeonGoldDeposit.update({
			where: { userId_dungeonId_mapId_level_x_y: { ...where, mapId, level, x, y } },
			data: { claimedAt: instant }
		});
		const replay = await withUserGameplayTransaction(userId, tx =>
			getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, noRandom)
		);
		expect(replay).toEqual({ reserve, deposits: [{ ...deposits[0], claimedAt: instant }, ...deposits.slice(1)] });
		expect(await prisma.userWallet.findMany({ where: { userId }, orderBy: { type: 'asc' } })).toEqual(walletBefore);
		expect(await prisma.mtDungeonGoldPool.count()).toBe(0);
	});

	it('rolls back the whole allocation when the caller fails after generation', async () => {
		const { id: userId } = await createTestUser();
		await expect(
			withUserGameplayTransaction(userId, async tx => {
				const { deposits } = await getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, low);
				expect(deposits).toHaveLength(4);
				throw new Error('fail after allocation');
			})
		).rejects.toThrow('fail after allocation');
		expect(await prisma.monislDungeonGoldReserve.count()).toBe(0);
		expect(await prisma.monislDungeonGoldDeposit.count()).toBe(0);
	});

	it('serializes two requests through the account lock and reuses the first complete allocation', async () => {
		const { id: userId } = await createTestUser();
		let draws = 0;
		const create = () =>
			withUserGameplayTransaction(userId, tx =>
				getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, min => {
					draws++;
					return min;
				})
			);
		const [a, b] = await Promise.all([create(), create()]);
		expect(a).toEqual(b);
		expect(draws).toBe(5);
		expect(await prisma.monislDungeonGoldReserve.count()).toBe(1);
		expect(await prisma.monislDungeonGoldDeposit.count()).toBe(4);
	});

	it('does not rewrite a reserve when the original definition or the stored algorithm version diverges', async () => {
		const { id: userId } = await createTestUser();
		const original = await withUserGameplayTransaction(userId, tx =>
			getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, low)
		);
		const archive = new MtDungeonArchive();
		const incompatibleArchive = {
			definition: (id: string) => archive.definition(id),
			configuration(mapId: string) {
				const cfg = structuredClone(archive.configuration(mapId));
				cfg.map.levels[0]!.rooms.find(room => room.item?.kind === 'IGold')!.item!.value++;
				return cfg;
			}
		};
		await expect(
			withUserGameplayTransaction(userId, tx =>
				getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, noRandom, incompatibleArchive)
			)
		).rejects.toMatchObject({ code: 'incompatible-existing-reserve' });
		expect(
			await withUserGameplayTransaction(userId, tx => getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, noRandom))
		).toEqual(original);

		const where = { userId, dungeonId };
		await expect(
			prisma.monislDungeonGoldReserve.update({ where: { userId_dungeonId: where }, data: { algorithmVersion: 2 } })
		).rejects.toThrow('MonislDungeonGoldReserve_totalGold_check');
		expect(await prisma.monislDungeonGoldReserve.findUnique({ where: { userId_dungeonId: where } })).toEqual(
			original.reserve
		);
		expect(await prisma.monislDungeonGoldDeposit.count()).toBe(4);
	});

	it.each(['missing', 'wrong-tile', 'wrong-total'] as const)(
		'preserves existing evidence for a %s allocation',
		async corruption => {
			const { id: userId } = await createTestUser();
			const { reserve, deposits } = await withUserGameplayTransaction(userId, tx =>
				getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, low)
			);
			const { mapId, level, x, y } = deposits[0]!;
			const where = { userId_dungeonId_mapId_level_x_y: { userId, dungeonId, mapId, level, x, y } };
			if (corruption === 'missing') await prisma.monislDungeonGoldDeposit.delete({ where });
			else {
				await prisma.monislDungeonGoldDeposit.update({
					where,
					data: corruption === 'wrong-tile' ? { x: x + 1000 } : { amount: { decrement: 1 } }
				});
			}

			const before = await prisma.monislDungeonGoldDeposit.findMany({ orderBy: [{ level: 'asc' }, { x: 'asc' }] });
			await expect(
				withUserGameplayTransaction(userId, tx => getOrCreateMonislGoldReserveTx(tx, userId, dungeonId, noRandom))
			).rejects.toMatchObject({ code: 'incompatible-existing-reserve' });
			expect(await prisma.monislDungeonGoldReserve.findFirst()).toEqual(reserve);
			expect(await prisma.monislDungeonGoldDeposit.findMany({ orderBy: [{ level: 'asc' }, { x: 'asc' }] })).toEqual(
				before
			);
		}
	);
});
