import { describe, expect, it, vi } from 'vitest';

import { GameLogType, MoneyType } from '../../../prisma/index.js';
import { updateAdminUserWallet } from '../../src/Admin/Controller/adminUser.controller.js';
import { updateAdminUserWalletHandler } from '../../src/Admin/Service/adminUserHandler.service.js';

const mocks = vi.hoisted(() => ({
	order: [] as string[],
	createLog: vi.fn(),
	tx: {} as Record<string, any>
}));

vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	withUserGameplayTransaction: async (userId: string, callback: (tx: unknown) => Promise<unknown>) => {
		mocks.order.push(`lock:${userId}`);
		return callback(mocks.tx);
	}
}));
vi.mock('../../src/Gamelog/Controller/gamelog.controller.js', () => ({
	createGameLog: (...args: unknown[]) => {
		mocks.order.push('log');
		return mocks.createLog(...args);
	},
	safeCreateGameLog: vi.fn()
}));

const target = '6a8f1c1e-1f7a-4a4b-9d5e-3f2b6c7d8e9f';

function walletTx(amount: number | null) {
	return {
		userWallet: {
			findUnique: vi.fn(async () => {
				mocks.order.push('read-wallet');
				return amount === null ? null : { amount };
			}),
			update: vi.fn(async (args: { data: { amount: number | { increment: number } } }) => {
				const locking = typeof args.data.amount === 'object';
				mocks.order.push(locking ? 'lock-wallet-row' : 'write-wallet');
				return { amount: locking ? amount : args.data.amount };
			}),
			create: vi.fn(async () => {
				mocks.order.push('create-wallet');
				return {};
			})
		}
	};
}

function request(body: object) {
	return {
		params: { id: target },
		body,
		user: { id: 'admin-account' },
		log: { error: vi.fn() }
	} as never;
}

function reply() {
	const send = vi.fn();
	return { status: vi.fn(() => ({ send })), send } as never;
}

describe('administrative wallet adjustments are atomic with their audit log (326B)', () => {
	it.each([
		[MoneyType.GOLD, 'add', 1_000, 1_500, GameLogType.AdminAddMoney],
		[MoneyType.TREASURE_TICKET, 'add', 3, 503, GameLogType.AdminAddMoney],
		[MoneyType.TREASURE_TICKET, 'remove', 3, 497, GameLogType.AdminRemoveMoney]
	])(
		'%s %s: locks the account, adjusts the wallet and logs in the same transaction',
		async (type, operation, amount, expected, logType) => {
			mocks.order.length = 0;
			mocks.tx = walletTx(500);
			mocks.createLog.mockResolvedValue({});

			await updateAdminUserWalletHandler(request({ type, operation, amount }), reply());

			expect(mocks.order).toEqual([`lock:${target}`, 'read-wallet', 'lock-wallet-row', 'write-wallet', 'log']);
			expect(mocks.tx.userWallet.update).toHaveBeenLastCalledWith({
				where: { userId_type: { userId: target, type } },
				data: { amount: expected }
			});
			expect(mocks.createLog).toHaveBeenCalledWith(
				{
					type: logType,
					actorUserId: 'admin-account',
					userId: target,
					values: [target, type, String(amount)],
					metadata: { section: 'wallet', payload: { type, operation, amount } }
				},
				mocks.tx
			);
		}
	);

	it('propagates a log failure so the transaction rolls the adjustment back (no 204)', async () => {
		mocks.order.length = 0;
		mocks.tx = walletTx(500);
		mocks.createLog.mockRejectedValue(new Error('log write failed'));
		const response = reply();

		await expect(
			updateAdminUserWalletHandler(request({ type: MoneyType.GOLD, operation: 'add', amount: 10 }), response)
		).rejects.toThrow('log write failed');

		expect((response as { status: ReturnType<typeof vi.fn> }).status).not.toHaveBeenCalled();
	});

	it('writes no log when the economic adjustment fails', async () => {
		mocks.order.length = 0;
		mocks.tx = walletTx(null);

		await expect(
			updateAdminUserWalletHandler(
				request({ type: MoneyType.TREASURE_TICKET, operation: 'remove', amount: 1 }),
				reply()
			)
		).rejects.toThrow('Wallet TREASURE_TICKET not found');

		expect(mocks.createLog).not.toHaveBeenCalled();
		expect(mocks.order).not.toContain('log');
	});

	it('rejects an invalid payload before taking any lock or writing anything', async () => {
		mocks.order.length = 0;
		mocks.tx = walletTx(500);
		const response = reply();

		await updateAdminUserWalletHandler(request({ type: MoneyType.GOLD, operation: 'add', amount: -5 }), response);

		expect((response as { status: ReturnType<typeof vi.fn> }).status).toHaveBeenCalledWith(400);
		expect(mocks.order).toEqual([]);
	});
});

describe('updateAdminUserWallet keeps the previous amount semantics (326B)', () => {
	it('floors a removal at zero and creates a missing wallet only on add', async () => {
		mocks.order.length = 0;
		const tx = walletTx(2);
		await updateAdminUserWallet(target, { type: MoneyType.GOLD, operation: 'remove', amount: 5 }, tx as never);
		expect(tx.userWallet.update).toHaveBeenLastCalledWith({
			where: { userId_type: { userId: target, type: MoneyType.GOLD } },
			data: { amount: 0 }
		});

		const empty = walletTx(null);
		await updateAdminUserWallet(target, { type: MoneyType.GOLD, operation: 'add', amount: 7 }, empty as never);
		expect(empty.userWallet.create).toHaveBeenCalledWith({ data: { userId: target, type: MoneyType.GOLD, amount: 7 } });
		expect(empty.userWallet.update).not.toHaveBeenCalled();
	});

	it('locks the wallet row before computing the new amount, so a concurrent write is never overwritten', async () => {
		mocks.order.length = 0;
		const tx = walletTx(10);
		await updateAdminUserWallet(target, { type: MoneyType.GOLD, operation: 'add', amount: 5 }, tx as never);
		expect(tx.userWallet.update).toHaveBeenNthCalledWith(1, {
			where: { userId_type: { userId: target, type: MoneyType.GOLD } },
			data: { amount: { increment: 0 } }
		});
		expect(tx.userWallet.update).toHaveBeenNthCalledWith(2, {
			where: { userId_type: { userId: target, type: MoneyType.GOLD } },
			data: { amount: 15 }
		});
	});
});
