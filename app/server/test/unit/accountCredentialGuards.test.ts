import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deleteUser } from '../../src/User/Controller/deleteUser.controller.js';
import { resetUser } from '../../src/User/Controller/resetUser.controller.js';

const mocks = vi.hoisted(() => ({
	compare: vi.fn(),
	userFind: vi.fn(),
	transaction: vi.fn(),
	lockSnapshot: vi.fn(),
	getSnapshot: vi.fn(),
	cleanup: vi.fn()
}));

vi.mock('bcrypt', () => ({ default: { compare: mocks.compare } }));
vi.mock('../../src/prisma.js', () => ({
	prisma: { user: { findUnique: mocks.userFind }, $transaction: mocks.transaction }
}));
vi.mock('../../src/Market/Helpers/cleanMarketForAccountDeletion.helper.js', () => ({
	cleanMarketForAccountDeletionTx: mocks.cleanup,
	getMarketAccountCleanupSnapshot: mocks.getSnapshot,
	lockMarketAccountCleanupTx: mocks.lockSnapshot,
	assertNoPendingMarketPurchaseForResetTx: vi.fn()
}));

function request() {
	return { user: { id: 'account' }, body: { password: 'verified-password' } } as never;
}

function reply() {
	return { clearCookie: vi.fn(), send: vi.fn() } as never;
}

describe('account deletion and reset credential guards', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.userFind.mockResolvedValue({ id: 'account', password: 'hash-v1' });
		mocks.compare.mockResolvedValue(true);
		mocks.getSnapshot.mockResolvedValue([]);
		mocks.lockSnapshot.mockResolvedValue([]);
	});

	it.each([
		['reset', resetUser],
		['deletion', deleteUser]
	])('rejects an incorrect %s password before reading or locking market participants', async (_name, handler) => {
		mocks.compare.mockResolvedValue(false);

		await expect(handler(request(), reply())).rejects.toThrow('invalidConfirmation');

		expect(mocks.getSnapshot).not.toHaveBeenCalled();
		expect(mocks.transaction).not.toHaveBeenCalled();
	});

	it('revalidates reset credentials with a conditional row write before deleting resources', async () => {
		const dinozDelete = vi.fn();
		const tx = {
			user: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), findUnique: vi.fn() },
			dinozStatus: { findFirst: vi.fn().mockResolvedValue(null) },
			dinoz: { deleteMany: dinozDelete }
		};
		mocks.transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) => callback(tx));

		await expect(resetUser(request(), reply())).rejects.toThrow('invalidConfirmation');

		expect(tx.user.updateMany).toHaveBeenCalledWith({
			where: { id: 'account', password: 'hash-v1' },
			data: { password: 'hash-v1' }
		});
		expect(tx.user.findUnique).not.toHaveBeenCalled();
		expect(dinozDelete).not.toHaveBeenCalled();
	});

	it('revalidates deletion credentials before account cleanup', async () => {
		const dinozDelete = vi.fn();
		const tx = {
			user: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), findUnique: vi.fn() },
			dinozStatus: { findFirst: vi.fn().mockResolvedValue(null) },
			dinoz: { deleteMany: dinozDelete }
		};
		mocks.transaction.mockImplementation(async (callback: (client: unknown) => Promise<unknown>) => callback(tx));

		await expect(deleteUser(request(), reply())).rejects.toThrow('invalidConfirmation');

		expect(tx.user.updateMany).toHaveBeenCalledWith({
			where: { id: 'account', password: 'hash-v1' },
			data: { password: 'hash-v1' }
		});
		expect(tx.user.findUnique).not.toHaveBeenCalled();
		expect(dinozDelete).not.toHaveBeenCalled();
	});
});
