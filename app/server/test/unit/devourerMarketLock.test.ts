import { describe, expect, it, vi } from 'vitest';

import { devourerAttackHandler } from '../../src/Dinoz/Service/devourer.service.js';

const mocks = vi.hoisted(() => ({
	lock: vi.fn(),
	territory: vi.fn(),
	findUser: vi.fn(),
	findDinoz: vi.fn(),
	findControl: vi.fn(),
	transaction: vi.fn()
}));

vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	lockUserGameplayTransaction: mocks.lock
}));
vi.mock('../../src/prisma.js', () => ({
	prisma: {
		$transaction: mocks.transaction,
		dinoz: { findFirst: mocks.findDinoz },
		devourerControl: { findUnique: mocks.findControl }
	}
}));

describe('Devourer market compatibility lock', () => {
	it('locks both accounts in stable order before the territory and reads fighters in that transaction', async () => {
		const userId = 'owner-id';
		const defenderId = 'defender-id';
		const req = { user: { id: userId }, params: { id: '10' } } as never;
		const reply = {} as never;
		const tx = {
			$executeRaw: mocks.territory,
			user: { findUnique: mocks.findUser },
			devourerControl: { findUnique: mocks.findControl }
		};
		mocks.transaction.mockImplementation(async (callback: (db: typeof tx) => Promise<unknown>) => callback(tx));
		mocks.findDinoz.mockResolvedValue({ placeId: 62 });
		mocks.findControl.mockResolvedValue({ userId: defenderId });
		mocks.findUser.mockResolvedValue(null);

		await expect(devourerAttackHandler(req, reply)).rejects.toThrow('userNotFound');

		expect(mocks.lock.mock.calls).toEqual([
			[tx, defenderId],
			[tx, userId]
		]);
		expect(mocks.territory).toHaveBeenCalledWith(expect.any(Array), 62);
		expect(mocks.lock.mock.invocationCallOrder[1]).toBeLessThan(mocks.territory.mock.invocationCallOrder[0]!);
		expect(mocks.territory.mock.invocationCallOrder[0]).toBeLessThan(mocks.findUser.mock.invocationCallOrder[0]!);
	});
});
