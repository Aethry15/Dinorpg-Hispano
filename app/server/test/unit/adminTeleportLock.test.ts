import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { teleportAdminDinoz, updateAdminDinozState } from '../../src/Admin/Controller/adminDinoz.controller.js';

const mocks = vi.hoisted(() => ({
	order: [] as string[],
	precheck: vi.fn(),
	lockedDinoz: vi.fn(),
	pendingOffer: vi.fn(),
	activeRuns: vi.fn(),
	updateMany: vi.fn(),
	globalUpdate: vi.fn()
}));

vi.mock('../../src/prisma.js', () => ({
	prisma: {
		dinoz: {
			findFirst: (...args: unknown[]) => {
				mocks.order.push('ownership-precheck');
				return mocks.precheck(...args);
			},
			update: mocks.globalUpdate
		}
	}
}));
vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	withUserGameplayTransaction: async (userId: string, callback: (tx: unknown) => Promise<unknown>) => {
		mocks.order.push(`lock:${userId}`);
		return callback({
			dinoz: {
				findFirst: (...args: unknown[]) => {
					mocks.order.push('locked-reread');
					return mocks.lockedDinoz(...args);
				},
				findMany: vi.fn().mockResolvedValue([{ id: 12, leaderId: null }]),
				updateMany: (...args: unknown[]) => {
					mocks.order.push('conditional-update');
					return mocks.updateMany(...args);
				}
			},
			mtDungeonRun: {
				findMany: (...args: unknown[]) => {
					mocks.order.push('dungeon-check');
					return mocks.activeRuns(...args);
				}
			},
			offer: {
				findFirst: (...args: unknown[]) => {
					mocks.order.push('pending-offer-check');
					return mocks.pendingOffer(...args);
				}
			}
		});
	}
}));
vi.mock('../../src/Level/Service/learnSkill.service.js', () => ({ addSkillToDinozWithEffects: vi.fn() }));

const owner = 'owner-account';
const pendingOfferQuery = {
	where: { dinozId: 12, status: { in: ['ONGOING', 'ENDED'] } },
	select: { id: true }
};

function available(state: string | null = null) {
	mocks.lockedDinoz.mockResolvedValue({ state });
	mocks.pendingOffer.mockResolvedValue(null);
}

beforeEach(() => {
	mocks.order.length = 0;
	mocks.activeRuns.mockResolvedValue([]);
	mocks.precheck.mockResolvedValue({ id: 12, userId: owner, placeId: PlaceEnum.PLACE_DU_MARCHE });
	mocks.updateMany.mockResolvedValue({ count: 1 });
});

describe('administrative teleport (334B, 336B)', () => {
	it('336-d: teleports an available Dinoz with a conditional update inside the owner lock', async () => {
		available();

		await teleportAdminDinoz(owner, 12, PlaceEnum.DINOVILLE);

		expect(mocks.order).toEqual([
			'ownership-precheck',
			`lock:${owner}`,
			'locked-reread',
			'pending-offer-check',
			'dungeon-check',
			'conditional-update'
		]);
		expect(mocks.pendingOffer).toHaveBeenCalledWith(pendingOfferQuery);
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: { id: 12, userId: owner, state: null },
			data: { placeId: PlaceEnum.DINOVILLE }
		});
		expect(mocks.globalUpdate).not.toHaveBeenCalled();
	});

	it('rejects a Dinoz in a persisted expedition before administrative teleport', async () => {
		available();
		mocks.activeRuns.mockResolvedValue([{ leaderDinozId: 12 }]);
		await expect(teleportAdminDinoz(owner, 12, PlaceEnum.DINOVILLE)).rejects.toThrow('dungeonActionBlocked');
		expect(mocks.order).toEqual([
			'ownership-precheck',
			`lock:${owner}`,
			'locked-reread',
			'pending-offer-check',
			'dungeon-check'
		]);
		expect(mocks.updateMany).not.toHaveBeenCalled();
	});

	it('336-a: rejects a Dinoz in selling state without any write', async () => {
		mocks.lockedDinoz.mockResolvedValue({ state: 'selling' });

		await expect(teleportAdminDinoz(owner, 12, PlaceEnum.DINOVILLE)).rejects.toThrow('invalidDinozState');

		expect(mocks.updateMany).not.toHaveBeenCalled();
		expect(mocks.globalUpdate).not.toHaveBeenCalled();
	});

	it('336-i: rejects a Dinoz whose state lost selling while an offer is still pending (historical inconsistency)', async () => {
		mocks.lockedDinoz.mockResolvedValue({ state: null });
		mocks.pendingOffer.mockResolvedValue({ id: 73 });

		await expect(teleportAdminDinoz(owner, 12, PlaceEnum.DINOVILLE)).rejects.toThrow('invalidDinozState');

		expect(mocks.updateMany).not.toHaveBeenCalled();
	});

	it('334-g: fails without any write when the Dinoz changed owner after the pre-check (e.g. market claim)', async () => {
		mocks.lockedDinoz.mockResolvedValue(null);

		await expect(teleportAdminDinoz(owner, 12, PlaceEnum.DINOVILLE)).rejects.toThrow('dinozNotFound');

		expect(mocks.updateMany).not.toHaveBeenCalled();
		expect(mocks.globalUpdate).not.toHaveBeenCalled();
	});

	it('fails without effect when the state changed between the locked re-read and the write', async () => {
		available();
		mocks.updateMany.mockResolvedValue({ count: 0 });

		await expect(teleportAdminDinoz(owner, 12, PlaceEnum.DINOVILLE)).rejects.toThrow('dinozNotFound');
	});

	it('rejects an unknown Dinoz before taking the lock', async () => {
		mocks.precheck.mockResolvedValue(null);

		await expect(teleportAdminDinoz(owner, 99, PlaceEnum.DINOVILLE)).rejects.toThrow('dinozNotFound');

		expect(mocks.order).toEqual(['ownership-precheck']);
	});
});

describe('administrative state change (336B)', () => {
	it('336-b: cannot remove the selling state', async () => {
		mocks.lockedDinoz.mockResolvedValue({ state: 'selling' });

		await expect(updateAdminDinozState(owner, 12, { state: null, stateTimer: null })).rejects.toThrow(
			'invalidDinozState'
		);

		expect(mocks.updateMany).not.toHaveBeenCalled();
		expect(mocks.globalUpdate).not.toHaveBeenCalled();
	});

	it('336-c: cannot replace the selling state by another state', async () => {
		mocks.lockedDinoz.mockResolvedValue({ state: 'selling' });

		await expect(updateAdminDinozState(owner, 12, { state: 'frozen' as never, stateTimer: null })).rejects.toThrow(
			'invalidDinozState'
		);

		expect(mocks.updateMany).not.toHaveBeenCalled();
	});

	it('336-c2: cannot create a selling state by hand (only publication does), before taking any lock', async () => {
		await expect(updateAdminDinozState(owner, 12, { state: 'selling' as never, stateTimer: null })).rejects.toThrow(
			'invalidDinozState'
		);

		expect(mocks.order).toEqual(['ownership-precheck']);
	});

	it('336-i: refuses any state change while an offer of the Dinoz is still pending', async () => {
		mocks.lockedDinoz.mockResolvedValue({ state: null });
		mocks.pendingOffer.mockResolvedValue({ id: 73 });

		await expect(updateAdminDinozState(owner, 12, { state: 'frozen' as never, stateTimer: null })).rejects.toThrow(
			'invalidDinozState'
		);

		expect(mocks.pendingOffer).toHaveBeenCalledWith(pendingOfferQuery);
		expect(mocks.updateMany).not.toHaveBeenCalled();
	});

	it('336-e: keeps legitimate changes of other states, conditionally and under the owner lock', async () => {
		available('frozen');

		await updateAdminDinozState(owner, 12, { state: null, stateTimer: '2026-12-03T10:00:00.000Z' });

		expect(mocks.order).toEqual([
			'ownership-precheck',
			`lock:${owner}`,
			'locked-reread',
			'pending-offer-check',
			'dungeon-check',
			'conditional-update'
		]);
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: { id: 12, userId: owner, state: 'frozen' },
			data: { state: null, stateTimer: new Date('2026-12-03T10:00:00.000Z') }
		});
		expect(mocks.globalUpdate).not.toHaveBeenCalled();
	});
});
