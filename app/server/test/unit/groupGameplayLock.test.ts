import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withDinozGroupGameplayLocks } from '../../src/Dinoz/Service/groupGameplayLock.helper.js';

const mocks = vi.hoisted(() => ({
	findUniqueOutside: vi.fn(),
	findUniqueInside: vi.fn(),
	transaction: vi.fn(),
	lock: vi.fn()
}));

vi.mock('../../src/prisma.js', () => ({
	prisma: {
		dinoz: { findUnique: mocks.findUniqueOutside },
		$transaction: mocks.transaction
	}
}));
vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	lockUserGameplayTransaction: mocks.lock
}));

describe('legacy group cleanup account locks', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('locks each distinct owner in stable order before running the operation', async () => {
		const snapshot = {
			id: 10,
			userId: 'owner-z',
			leaderId: null,
			followers: [
				{ id: 11, userId: 'owner-b' },
				{ id: 12, userId: 'owner-a' },
				{ id: 13, userId: 'owner-b' }
			]
		};
		const tx = { dinoz: { findUnique: mocks.findUniqueInside } };
		mocks.findUniqueOutside.mockResolvedValue(snapshot);
		mocks.findUniqueInside.mockResolvedValue(snapshot);
		mocks.transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) => callback(tx));
		const operation = vi.fn().mockResolvedValue('done');

		await expect(withDinozGroupGameplayLocks('owner-z', 10, operation)).resolves.toBe('done');

		expect(mocks.lock.mock.calls.map(call => call[1])).toEqual(['owner-a', 'owner-b', 'owner-z']);
		expect(operation).toHaveBeenCalledWith(tx);
	});

	it('reports a missing Dinoz as not found without opening a transaction (AA-01)', async () => {
		mocks.findUniqueOutside.mockResolvedValue(null);
		const operation = vi.fn();

		await expect(withDinozGroupGameplayLocks('owner', 10, operation)).rejects.toThrow('dinozNotFound');
		expect(mocks.transaction).not.toHaveBeenCalled();
		expect(mocks.lock).not.toHaveBeenCalled();
		expect(operation).not.toHaveBeenCalled();
	});

	it('reports a Dinoz of another account as not belonging to the user (AA-01)', async () => {
		mocks.findUniqueOutside.mockResolvedValue({ id: 10, userId: 'other', leaderId: null, followers: [] });
		const operation = vi.fn();

		await expect(withDinozGroupGameplayLocks('owner', 10, operation)).rejects.toThrow('dinozDoesNotBelongToUser');
		expect(mocks.transaction).not.toHaveBeenCalled();
		expect(operation).not.toHaveBeenCalled();
	});

	it('aborts when the Dinoz disappears between the provisional read and the locked reread', async () => {
		mocks.findUniqueOutside.mockResolvedValue({ id: 10, userId: 'owner', leaderId: null, followers: [] });
		mocks.findUniqueInside.mockResolvedValue(null);
		mocks.transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) =>
			callback({ dinoz: { findUnique: mocks.findUniqueInside } })
		);
		const operation = vi.fn();

		await expect(withDinozGroupGameplayLocks('owner', 10, operation)).rejects.toThrow('invalidDinozState');
		expect(operation).not.toHaveBeenCalled();
	});

	it('aborts before writing if the follower owner set changed after account locks', async () => {
		mocks.findUniqueOutside.mockResolvedValue({
			id: 10,
			userId: 'owner',
			leaderId: null,
			followers: [{ id: 11, userId: 'follower-owner' }]
		});
		mocks.findUniqueInside.mockResolvedValue({ id: 10, userId: 'owner', leaderId: null, followers: [] });
		mocks.transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) =>
			callback({ dinoz: { findUnique: mocks.findUniqueInside } })
		);
		const operation = vi.fn();

		await expect(withDinozGroupGameplayLocks('owner', 10, operation)).rejects.toThrow('invalidDinozState');
		expect(operation).not.toHaveBeenCalled();
	});
});
