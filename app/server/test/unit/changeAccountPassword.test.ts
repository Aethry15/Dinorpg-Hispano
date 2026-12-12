import { beforeEach, describe, expect, it, vi } from 'vitest';

import { changeUserPassword } from '../../src/User/Service/changeUserPassword.service.js';

const mocks = vi.hoisted(() => ({
	findUnique: vi.fn(),
	updateMany: vi.fn(),
	compare: vi.fn(),
	hash: vi.fn()
}));

vi.mock('bcrypt', () => ({ default: { compare: mocks.compare, hash: mocks.hash } }));
vi.mock('../../src/prisma.js', () => ({
	prisma: { user: { findUnique: mocks.findUnique, updateMany: mocks.updateMany } }
}));

const request = {
	user: { id: 'synthetic' },
	body: { oldPassword: 'previous-synthetic', newPassword: 'new-synthetic' }
} as Parameters<typeof changeUserPassword>[0];

describe('password change compares the effective stored hash at write time', () => {
	beforeEach(() => {
		mocks.findUnique.mockResolvedValue({ id: 'synthetic', password: 'hash-before' });
		mocks.compare.mockResolvedValue(true);
		mocks.hash.mockResolvedValue('hash-after');
	});

	it('preserves the ordinary 204 and conditions the write on the verified hash', async () => {
		mocks.updateMany.mockResolvedValue({ count: 1 });
		const send = vi.fn();
		const status = vi.fn().mockReturnValue({ send });

		await changeUserPassword(request, { status } as unknown as Parameters<typeof changeUserPassword>[1]);

		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: { id: 'synthetic', password: 'hash-before' },
			data: { password: 'hash-after' }
		});
		expect(status).toHaveBeenCalledWith(204);
		expect(send).toHaveBeenCalledOnce();
	});

	it('rejects a request whose verified hash changed before its write', async () => {
		mocks.updateMany.mockResolvedValue({ count: 0 });
		const status = vi.fn();

		await expect(
			changeUserPassword(request, { status } as unknown as Parameters<typeof changeUserPassword>[1])
		).rejects.toThrow('Ancien mot de passe incorrect');
		expect(status).not.toHaveBeenCalled();
	});

	it('leaves the password untouched if the current password is incorrect', async () => {
		mocks.compare.mockResolvedValue(false);
		await expect(changeUserPassword(request, {} as Parameters<typeof changeUserPassword>[1])).rejects.toThrow(
			'Ancien mot de passe incorrect'
		);
		expect(mocks.hash).not.toHaveBeenCalled();
		expect(mocks.updateMany).not.toHaveBeenCalled();
	});
});
