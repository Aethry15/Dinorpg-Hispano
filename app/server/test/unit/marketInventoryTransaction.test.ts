import { itemList } from '@dinorpg/core/models/items/itemList.js';
import { describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import {
	assertUserCanReceiveOfferContent,
	assertUserOwnsOfferContent
} from '../../src/Market/Helpers/marketInventory.helper.js';

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { user: { findUniqueOrThrow: vi.fn() } } }));
vi.mock('../../src/prisma.js', () => ({ prisma: prismaMock }));

const sellableItem = Object.values(itemList).find(item => item.sellable !== false)!;

describe('market inventory transaction client', () => {
	it('checks offer ownership through the supplied transaction client', async () => {
		const findUniqueOrThrow = vi.fn().mockResolvedValue({
			items: [{ itemId: sellableItem.itemId, quantity: 2 }],
			ingredients: []
		});
		const tx = { user: { findUniqueOrThrow } } as unknown as Prisma.TransactionClient;

		await assertUserOwnsOfferContent('seller', [{ itemId: sellableItem.itemId, quantity: 2 }], [], tx);

		expect(findUniqueOrThrow).toHaveBeenCalledOnce();
		expect(findUniqueOrThrow.mock.calls[0][0]).toMatchObject({ where: { id: 'seller' } });
		expect(prismaMock.user.findUniqueOrThrow).not.toHaveBeenCalled();
	});

	it('checks receipt capacity through the transaction client and preserves the item limit', async () => {
		const findUniqueOrThrow = vi.fn().mockResolvedValue({
			id: 'winner',
			shopKeeper: false,
			leader: false,
			messie: false,
			items: [{ itemId: sellableItem.itemId, quantity: sellableItem.maxQuantity }],
			ingredients: [],
			_count: { dinoz: 0 }
		});
		const tx = { user: { findUniqueOrThrow } } as unknown as Prisma.TransactionClient;

		await expect(
			assertUserCanReceiveOfferContent(
				'winner',
				{ items: [{ itemId: sellableItem.itemId, quantity: 1 }], ingredients: [] },
				tx
			)
		).rejects.toThrow('tooMuchItem');
		expect(findUniqueOrThrow).toHaveBeenCalledOnce();
		expect(prismaMock.user.findUniqueOrThrow).not.toHaveBeenCalled();
	});

	it('preserves existing global-client behavior for legacy callers', async () => {
		prismaMock.user.findUniqueOrThrow.mockResolvedValue({ items: [], ingredients: [] });

		await expect(assertUserOwnsOfferContent('seller', [], [])).resolves.toBeUndefined();
		expect(prismaMock.user.findUniqueOrThrow).toHaveBeenCalledOnce();
	});
});
