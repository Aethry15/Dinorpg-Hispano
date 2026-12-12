import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DinozState } from '../../../prisma/index.js';
import { disband } from '../../src/Dinoz/Service/disbandDinozTeam.service.js';
import { freezeDinoz } from '../../src/Dinoz/Service/freezeDinoz.service.js';
import { resurrectDinoz } from '../../src/Dinoz/Service/resurrectDinoz.service.js';
import { unfreezeDinoz } from '../../src/Dinoz/Service/unfreezeDinoz.service.js';

const mocks = vi.hoisted(() => ({
	tx: {} as Record<string, any>,
	withGameplayTransaction: vi.fn(),
	withGroupGameplayLocks: vi.fn(),
	assertCanFreeze: vi.fn(),
	assertNotConcentrating: vi.fn(),
	assertCanUnfreeze: vi.fn(),
	getActiveCount: vi.fn(),
	getMaxDinoz: vi.fn(),
	getUnfreezeAt: vi.fn(),
	advanceStar: vi.fn(),
	incrementStat: vi.fn(),
	safeLog: vi.fn()
}));

vi.mock('../../src/Scenario/Controller/starScenario.controller.js', () => ({
	advanceStarScenarioOnNaturalResurrectTx: mocks.advanceStar
}));
vi.mock('../../src/Stats/stats.service.js', () => ({ incrementUserStat: mocks.incrementStat }));
vi.mock('../../src/Gamelog/Controller/gamelog.controller.js', () => ({ safeCreateGameLog: mocks.safeLog }));

vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	withUserGameplayTransaction: (userId: string, callback: (tx: unknown) => Promise<unknown>) =>
		mocks.withGameplayTransaction(userId, callback)
}));
vi.mock('../../src/Dinoz/Service/groupGameplayLock.helper.js', () => ({
	withDinozGroupGameplayLocks: (_userId: string, _dinozId: number, callback: (tx: unknown) => Promise<unknown>) =>
		mocks.withGroupGameplayLocks(_userId, _dinozId, callback)
}));
vi.mock('../../src/utils/dinoz/canFreezeDinozAction.js', () => ({
	assertCanFreezeDinozAction: mocks.assertCanFreeze,
	assertCanStartUnfreezingDinozAction: mocks.assertCanUnfreeze,
	getUnfreezeAt: mocks.getUnfreezeAt
}));
vi.mock('../../src/Dinoz/Controller/concentrationDinoz.controller.js', () => ({
	assertDinozNotConcentratingTx: mocks.assertNotConcentrating
}));
vi.mock('../../src/Dinoz/Controller/getActiveDinoz.js', () => ({
	getActiveDinozCount: mocks.getActiveCount,
	getUserMaxDinoz: mocks.getMaxDinoz
}));

function request(id = '12') {
	return { user: { id: 'account' }, params: { id } } as never;
}

function reply() {
	return { send: vi.fn((body: unknown) => body) } as never;
}

describe('Dinoz operations coordinated with market capacity and state', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		const run = (callback: (tx: unknown) => Promise<unknown>) => {
			mocks.tx.dinoz.findMany = vi.fn().mockResolvedValue([{ id: 12, leaderId: null }]);
			mocks.tx.mtDungeonRun = { findMany: vi.fn().mockResolvedValue([]) };
			return callback(mocks.tx);
		};
		mocks.withGameplayTransaction.mockImplementation(async (_userId, callback) => run(callback));
		mocks.withGroupGameplayLocks.mockImplementation(async (_userId, _dinozId, callback) => run(callback));
		mocks.getUnfreezeAt.mockReturnValue(new Date('2099-01-01T00:00:00.000Z'));
		mocks.getActiveCount.mockResolvedValue(1);
		mocks.getMaxDinoz.mockReturnValue(10);
		mocks.assertCanFreeze.mockImplementation(() => undefined);
		mocks.assertCanUnfreeze.mockImplementation(() => undefined);
		mocks.assertNotConcentrating.mockResolvedValue(undefined);
	});

	it('does not detach group members when freezing loses its conditional state transition', async () => {
		const updateMany = vi.fn().mockResolvedValue({ count: 0 });
		mocks.tx = {
			dinoz: {
				findUnique: vi.fn().mockResolvedValue({
					id: 12,
					userId: 'account',
					placeId: 4,
					life: 10,
					state: null,
					stateTimer: null,
					leaderId: null,
					status: [],
					followers: [{ id: 13 }]
				}),
				updateMany
			}
		};

		await expect(freezeDinoz(request(), reply())).rejects.toThrow('invalidDinozState');

		expect(mocks.withGroupGameplayLocks).toHaveBeenCalledWith('account', 12, expect.any(Function));
		expect(mocks.tx.dinoz.findMany).toHaveBeenCalledWith({
			where: { id: { in: [12] }, userId: 'account' },
			select: { id: true, leaderId: true }
		});
		expect(mocks.assertNotConcentrating).toHaveBeenCalledWith(mocks.tx, 12);
		expect(updateMany).toHaveBeenCalledOnce();
	});

	it('checks every expected follower detach before completing a valid freeze', async () => {
		const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 });
		mocks.tx = {
			dinoz: {
				findUnique: vi.fn().mockResolvedValue({
					id: 12,
					userId: 'account',
					placeId: 4,
					life: 10,
					state: null,
					stateTimer: null,
					leaderId: null,
					status: [],
					followers: [{ id: 13 }, { id: 14 }]
				}),
				updateMany
			}
		};

		await expect(freezeDinoz(request(), reply())).rejects.toThrow('invalidDinozState');

		expect(updateMany).toHaveBeenCalledTimes(2);
		expect(updateMany.mock.calls[1][0].where.id.in).toEqual([13, 14]);
	});

	it('rejects unfreezing before writing when the transactional capacity rule fails', async () => {
		const updateMany = vi.fn();
		mocks.assertCanUnfreeze.mockImplementation(() => {
			throw new Error('tooManyActiveDinoz');
		});
		mocks.tx = {
			dinoz: {
				findUnique: vi.fn().mockResolvedValue({
					id: 12,
					userId: 'account',
					state: DinozState.frozen,
					stateTimer: null
				}),
				updateMany
			},
			user: { findUnique: vi.fn().mockResolvedValue({ id: 'account', leader: false, messie: false }) }
		};

		await expect(unfreezeDinoz(request(), reply())).rejects.toThrow('tooManyActiveDinoz');

		expect(mocks.getActiveCount).toHaveBeenCalledWith('account', mocks.tx);
		expect(updateMany).not.toHaveBeenCalled();
	});

	it('does not complete unfreezing if the conditional state transition affects no row', async () => {
		const updateMany = vi.fn().mockResolvedValue({ count: 0 });
		mocks.tx = {
			dinoz: {
				findUnique: vi.fn().mockResolvedValue({
					id: 12,
					userId: 'account',
					state: DinozState.frozen,
					stateTimer: null
				}),
				updateMany
			},
			user: { findUnique: vi.fn().mockResolvedValue({ id: 'account', leader: false, messie: false }) }
		};

		await expect(unfreezeDinoz(request(), reply())).rejects.toThrow('invalidDinozState');

		expect(updateMany).toHaveBeenCalledOnce();
		expect(updateMany.mock.calls[0][0].where).toMatchObject({ id: 12, userId: 'account', state: DinozState.frozen });
	});

	it('disbands an inherited cross-account follower without changing its owner', async () => {
		const updateMany = vi.fn().mockResolvedValue({ count: 1 });
		mocks.tx = {
			dinoz: {
				findUnique: vi.fn().mockResolvedValue({
					id: 12,
					userId: 'account',
					followers: [{ id: 13, userId: 'legacy-owner' }]
				}),
				updateMany
			}
		};

		await disband(request(), reply());

		expect(updateMany).toHaveBeenCalledWith({
			where: { id: { in: [13] }, leaderId: 12 },
			data: { leaderId: null }
		});
	});

	it('rejects ordinary resurrection of a Dinoz that is currently listed for sale', async () => {
		const updateMany = vi.fn();
		mocks.tx = {
			dinoz: {
				findUnique: vi.fn().mockResolvedValue({
					id: 12,
					userId: 'account',
					name: 'Listed',
					life: 0,
					state: DinozState.selling,
					experience: 10,
					placeId: 1,
					followers: []
				}),
				updateMany
			}
		};

		await expect(resurrectDinoz(request(), reply())).rejects.toThrow('dinozAlreadySelling');
		expect(updateMany).not.toHaveBeenCalled();
	});

	describe('ordinary resurrection with a group (AUD-07)', () => {
		const deadLeader = {
			id: 12,
			userId: 'account',
			name: 'Leader',
			life: 0,
			state: null,
			experience: 10,
			placeId: 3,
			followers: [
				{ id: 13, userId: 'account' },
				{ id: 14, userId: 'legacy-owner' }
			]
		};

		it('resurrects conditionally and detaches own and cross-account followers without changing owners', async () => {
			const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 2 });
			mocks.tx = { dinoz: { findUnique: vi.fn().mockResolvedValue(deadLeader), updateMany } };
			mocks.advanceStar.mockResolvedValue(false);

			await resurrectDinoz(request(), reply());

			expect(updateMany).toHaveBeenNthCalledWith(1, {
				where: { id: 12, userId: 'account', state: null, life: { lte: 0 }, placeId: 3 },
				data: expect.objectContaining({ life: 1, experience: 5, leaderId: null })
			});
			expect(updateMany).toHaveBeenNthCalledWith(2, {
				where: { id: { in: [13, 14] }, leaderId: 12 },
				data: { leaderId: null }
			});
			expect(mocks.incrementStat).toHaveBeenCalledOnce();
			expect(mocks.safeLog).toHaveBeenCalledOnce();
		});

		it('aborts before scenario progress and stats when a follower changed concurrently', async () => {
			const updateMany = vi.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 1 });
			mocks.tx = { dinoz: { findUnique: vi.fn().mockResolvedValue(deadLeader), updateMany } };

			await expect(resurrectDinoz(request(), reply())).rejects.toThrow('invalidDinozState');

			expect(mocks.advanceStar).not.toHaveBeenCalled();
			expect(mocks.incrementStat).not.toHaveBeenCalled();
			expect(mocks.safeLog).not.toHaveBeenCalled();
		});

		it('does not touch followers when the conditional resurrection loses its race', async () => {
			const updateMany = vi.fn().mockResolvedValueOnce({ count: 0 });
			mocks.tx = { dinoz: { findUnique: vi.fn().mockResolvedValue(deadLeader), updateMany } };

			await expect(resurrectDinoz(request(), reply())).rejects.toThrow('invalidDinozState');

			expect(updateMany).toHaveBeenCalledOnce();
			expect(mocks.advanceStar).not.toHaveBeenCalled();
		});
	});
});
