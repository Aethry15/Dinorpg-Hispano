import { describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import {
	lockMarketAccountsTx,
	lockMarketOffersTx,
	lockMarketOfferTx,
	lockMarketSellerTx
} from '../../src/Market/Helpers/marketLocks.helper.js';

vi.mock('../../src/prisma.js', () => ({ prisma: { $transaction: vi.fn() } }));

describe('market transaction locks', () => {
	it('deduplicates and orders account locks by stable string order', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await lockMarketAccountsTx(tx, ['user-z', 'user-a', 'user-z', '', undefined, 'user-b']);

		expect(executeRaw.mock.calls.map(call => (call as unknown as [TemplateStringsArray, string])[1])).toEqual([
			'gameplay:user-a',
			'gameplay:user-b',
			'gameplay:user-z'
		]);
	});

	it('retains the historical seller advisory lock as a separate ordered lock', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await lockMarketAccountsTx(tx, ['seller']);
		await lockMarketSellerTx(tx, 'seller');

		expect(executeRaw).toHaveBeenCalledTimes(2);
		expect((executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, string])[1]).toBe('gameplay:seller');
		expect((executeRaw.mock.calls[1] as unknown as [TemplateStringsArray, string])[0].join('?')).toContain(
			'hashtextextended'
		);
		expect((executeRaw.mock.calls[1] as unknown as [TemplateStringsArray, string])[1]).toBe('seller');
	});

	it('orders and deduplicates offer locks numerically using the existing offer key', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await lockMarketOffersTx(tx, [29, 4, 29, 12]);

		expect(executeRaw.mock.calls.map(call => (call as unknown as [TemplateStringsArray, number])[1])).toEqual([
			4, 12, 29
		]);
		expect((executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, number])[0].join('?')).toContain(
			'pg_advisory_xact_lock'
		);
	});

	it('uses the same offer lock for a single offer', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await lockMarketOfferTx(tx, 71);

		expect(executeRaw).toHaveBeenCalledOnce();
		expect((executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, number])[1]).toBe(71);
	});
});
