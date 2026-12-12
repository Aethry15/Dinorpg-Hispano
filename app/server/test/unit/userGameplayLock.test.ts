import { describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import {
	lockUserGameplayTransaction,
	withUserGameplayLock,
	withUserGameplayTransaction
} from '../../src/utils/database/userGameplayLock.js';

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { $transaction: vi.fn() } }));

vi.mock('../../src/prisma.js', () => ({ prisma: prismaMock }));

describe('user gameplay transaction lock', () => {
	it('uses the established account lock key for the supplied transaction', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await lockUserGameplayTransaction(tx, 'account-42');

		expect(executeRaw).toHaveBeenCalledOnce();
		const [statement, lockKey] = executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, string];
		expect(statement.join('?')).toContain('pg_advisory_xact_lock');
		expect(lockKey).toBe('gameplay:account-42');
	});

	it('uses distinct lock keys for different accounts', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await lockUserGameplayTransaction(tx, 'account-1');
		await lockUserGameplayTransaction(tx, 'account-2');

		expect(executeRaw.mock.calls.map(call => (call as unknown as [TemplateStringsArray, string])[1])).toEqual([
			'gameplay:account-1',
			'gameplay:account-2'
		]);
	});

	it('acquires a given account lock only once per transaction, including concurrent calls', async () => {
		const executeRaw = vi.fn(async () => 1);
		const tx = { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient;

		await Promise.all([
			lockUserGameplayTransaction(tx, 'account-once'),
			lockUserGameplayTransaction(tx, 'account-once')
		]);

		expect(executeRaw).toHaveBeenCalledOnce();
	});

	it('runs the transaction callback with the same client after acquiring the account lock', async () => {
		const events: string[] = [];
		const tx = {
			$executeRaw: vi.fn(async () => {
				events.push('lock');
				return 1;
			})
		} as unknown as Prisma.TransactionClient;
		prismaMock.$transaction.mockImplementation(async callback => callback(tx));
		const callback = vi.fn(async receivedTx => {
			events.push('callback');
			return receivedTx;
		});

		await expect(withUserGameplayTransaction('account-7', callback)).resolves.toBe(tx);
		expect(events).toEqual(['lock', 'callback']);
		expect(callback).toHaveBeenCalledWith(tx);
		expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 5_000, timeout: 30_000 });
	});

	it('preserves the legacy no-argument callback interface and transaction options', async () => {
		const events: string[] = [];
		const tx = {
			$executeRaw: vi.fn(async () => {
				events.push('lock');
				return 1;
			})
		} as unknown as Prisma.TransactionClient;
		prismaMock.$transaction.mockImplementation(async callback => callback(tx));
		const callback = vi.fn(async () => {
			events.push('callback');
			return 'done';
		});

		await expect(withUserGameplayLock('account-8', callback)).resolves.toBe('done');
		expect(events).toEqual(['lock', 'callback']);
		expect(callback).toHaveBeenCalledOnce();
		expect(callback).toHaveBeenCalledWith();
		expect(prismaMock.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 5_000, timeout: 30_000 });
	});
});
