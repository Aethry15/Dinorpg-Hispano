import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { ShopType } from '@dinorpg/core/models/enums/ShopType.js';
import type { ShopFiche } from '@dinorpg/core/models/shop/shopFiche.js';
import { describe, expect, it, vi } from 'vitest';

import { purchaseItemWithGold } from '../../src/Shop/Controller/purchaseItemWithGold.controller.js';

const mocks = vi.hoisted(() => ({
	order: [] as string[],
	removeMoney: vi.fn(),
	safeLog: vi.fn(),
	shopCondition: vi.fn(),
	tx: {} as Record<string, any>
}));

vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	withUserGameplayTransaction: async (userId: string, callback: (tx: unknown) => Promise<unknown>) => {
		mocks.order.push(`lock:${userId}`);
		return callback(mocks.tx);
	}
}));
vi.mock('../../src/User/Controller/money.controller.js', () => ({
	removeMoneyTx: (...args: unknown[]) => {
		mocks.order.push('debit');
		return mocks.removeMoney(...args);
	}
}));
vi.mock('../../src/Gamelog/Controller/gamelog.controller.js', () => ({ safeCreateGameLog: mocks.safeLog }));
vi.mock('../../src/Shop/Controller/checkShopCondition.controller.js', () => ({
	checkShopCondition: (...args: unknown[]) => {
		mocks.order.push('shop-condition');
		return mocks.shopCondition(...args);
	}
}));

const buyer = 'buyer-account';

function inventory(quantity: number | null) {
	return {
		userItems: {
			findUnique: vi.fn(async () => {
				mocks.order.push('read-inventory');
				return quantity === null ? null : { quantity };
			}),
			upsert: vi.fn(async () => {
				mocks.order.push('upsert');
				return { itemId: 7, quantity: (quantity ?? 0) + 2 };
			})
		}
	};
}

describe('gold purchases coordinated with market deliveries (321B)', () => {
	it('takes the account gameplay lock before debiting, re-reads capacity, then delivers once', async () => {
		mocks.order.length = 0;
		mocks.tx = inventory(3);
		mocks.removeMoney.mockResolvedValue({ amount: 80 });

		const result = await purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 2, unitPrice: 10, maxQuantity: 5 });

		expect(mocks.order).toEqual([`lock:${buyer}`, 'debit', 'read-inventory', 'upsert']);
		expect(mocks.removeMoney).toHaveBeenCalledWith(mocks.tx, buyer, 20);
		expect(mocks.tx.userItems.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				update: { quantity: { increment: 2 } },
				create: { userId: buyer, itemId: 7, quantity: 2 }
			})
		);
		expect(result.totalPrice).toBe(20);
		expect(mocks.safeLog).toHaveBeenCalledOnce(); // GoldLost only after the transaction committed
	});

	it('rejects when the re-read inventory has no room; the debit is inside the rolled-back transaction', async () => {
		mocks.order.length = 0;
		mocks.tx = inventory(4);
		mocks.removeMoney.mockResolvedValue({ amount: 80 });

		await expect(
			purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 2, unitPrice: 10, maxQuantity: 5 })
		).rejects.toThrow('maxQuantityInventory');

		expect(mocks.tx.userItems.upsert).not.toHaveBeenCalled();
		expect(mocks.safeLog).not.toHaveBeenCalled();
		// The only debit happened inside the same gameplay transaction, so it is rolled back with it.
		expect(mocks.order).toEqual([`lock:${buyer}`, 'debit', 'read-inventory']);
	});

	it('rejects an insufficient balance before reading or touching the inventory', async () => {
		mocks.order.length = 0;
		mocks.tx = inventory(0);
		mocks.removeMoney.mockRejectedValue(new Error('notEnoughMoney'));

		await expect(
			purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5 })
		).rejects.toThrow('notEnoughMoney');

		expect(mocks.tx.userItems.findUnique).not.toHaveBeenCalled();
		expect(mocks.tx.userItems.upsert).not.toHaveBeenCalled();
		expect(mocks.safeLog).not.toHaveBeenCalled();
	});

	it('propagates an intermediate failure without logging a purchase that did not commit', async () => {
		mocks.order.length = 0;
		mocks.tx = inventory(null);
		mocks.tx.userItems.upsert.mockRejectedValue(new Error('write failed'));
		mocks.removeMoney.mockResolvedValue({ amount: 90 });

		await expect(
			purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5 })
		).rejects.toThrow('write failed');

		expect(mocks.safeLog).not.toHaveBeenCalled();
	});

	it('keeps price, quantity and limit exactly as given by the shop', async () => {
		mocks.order.length = 0;
		mocks.tx = inventory(0);
		mocks.removeMoney.mockResolvedValue({ amount: 0 });

		await purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 5, unitPrice: 13, maxQuantity: 5 });

		expect(mocks.removeMoney).toHaveBeenCalledWith(mocks.tx, buyer, 65);
		expect(mocks.tx.userItems.upsert).toHaveBeenCalledWith(
			expect.objectContaining({ update: { quantity: { increment: 5 } } })
		);
	});

	describe('shop access revalidated inside the locked transaction (327B)', () => {
		const shop = {
			shopId: 4,
			placeId: PlaceEnum.PLACE_DU_MARCHE,
			type: ShopType.CLASSIC,
			listItemsSold: []
		} as unknown as ShopFiche;
		const cursedShop = { ...shop, type: ShopType.CURSED } as ShopFiche;

		function withDinoz(rows: { placeId: number; status: { statusId: number }[] }[], quantity = 0) {
			const tx = inventory(quantity);
			return {
				...tx,
				dinoz: {
					findMany: vi.fn(async () => {
						mocks.order.push('read-dinoz');
						return rows;
					})
				}
			};
		}

		it('re-reads presence and condition after the lock and before any debit', async () => {
			mocks.order.length = 0;
			mocks.tx = withDinoz([{ placeId: PlaceEnum.PLACE_DU_MARCHE, status: [] }]);
			mocks.removeMoney.mockResolvedValue({ amount: 90 });
			mocks.shopCondition.mockResolvedValue(undefined);

			await purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5, shop });

			expect(mocks.order).toEqual([
				`lock:${buyer}`,
				'read-dinoz',
				'shop-condition',
				'debit',
				'read-inventory',
				'upsert'
			]);
			expect(mocks.tx.dinoz.findMany).toHaveBeenCalledWith({
				where: {
					userId: buyer,
					OR: [{ state: null }, { state: { not: { in: ['frozen', 'sacrificed'] } } }]
				},
				select: { placeId: true, status: { select: { statusId: true } } }
			});
			expect(mocks.shopCondition).toHaveBeenCalledWith(shop, buyer, mocks.tx);
		});

		it('rejects without debit when no Dinoz is at the shop anymore (moved, frozen or transferred meanwhile)', async () => {
			mocks.order.length = 0;
			mocks.tx = withDinoz([{ placeId: PlaceEnum.DINOVILLE, status: [] }]);
			mocks.removeMoney.mockResolvedValue({ amount: 90 });

			await expect(
				purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5, shop })
			).rejects.toThrow("You don't have any dinoz at the shop's location");

			expect(mocks.removeMoney).not.toHaveBeenCalled();
			expect(mocks.tx.userItems.upsert).not.toHaveBeenCalled();
			expect(mocks.safeLog).not.toHaveBeenCalled();
		});

		it('keeps the cursed-shop rule: presence must be a cursed Dinoz', async () => {
			mocks.order.length = 0;
			mocks.tx = withDinoz([{ placeId: PlaceEnum.PLACE_DU_MARCHE, status: [] }]);

			await expect(
				purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5, shop: cursedShop })
			).rejects.toThrow('cursed dinoz');

			mocks.order.length = 0;
			mocks.tx = withDinoz([{ placeId: PlaceEnum.PLACE_DU_MARCHE, status: [{ statusId: DinozStatusId.CURSED }] }]);
			mocks.removeMoney.mockResolvedValue({ amount: 90 });
			mocks.shopCondition.mockResolvedValue(undefined);
			await expect(
				purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5, shop: cursedShop })
			).resolves.toMatchObject({ totalPrice: 10 });
		});

		it('rejects without debit when the shop condition no longer holds', async () => {
			mocks.order.length = 0;
			mocks.tx = withDinoz([{ placeId: PlaceEnum.PLACE_DU_MARCHE, status: [] }]);
			mocks.shopCondition.mockRejectedValue(new Error('Shop access conditions are not satisfied'));

			await expect(
				purchaseItemWithGold({ userId: buyer, itemId: 7, quantity: 1, unitPrice: 10, maxQuantity: 5, shop })
			).rejects.toThrow('Shop access conditions are not satisfied');

			expect(mocks.removeMoney).not.toHaveBeenCalled();
			expect(mocks.tx.userItems.upsert).not.toHaveBeenCalled();
		});
	});
});
