import { beforeEach, describe, expect, it, vi } from 'vitest';

import { updateClanName } from '../../src/Clan/Service/clan.service.js';
import { getClanEventRanking } from '../../src/Ranking/Controller/getEventRanking.controller.js';

const mocks = vi.hoisted(() => ({
	trackingFind: vi.fn(),
	trackingCount: vi.fn(),
	trackingUpdateMany: vi.fn(),
	clanFindMany: vi.fn(),
	clanFindUnique: vi.fn(),
	clanUpdate: vi.fn(),
	historyCreate: vi.fn(),
	memberHasRight: vi.fn(),
	activeGameEvents: vi.fn()
}));

vi.mock('../../src/prisma.js', () => {
	const tx = {
		clan: { findUniqueOrThrow: mocks.clanFindUnique, update: mocks.clanUpdate },
		clanHistory: { create: mocks.historyCreate },
		clanEventTracking: { updateMany: mocks.trackingUpdateMany }
	};
	return {
		prisma: {
			clanEventTracking: { findMany: mocks.trackingFind, count: mocks.trackingCount },
			clan: { findMany: mocks.clanFindMany },
			$transaction: (run: (client: typeof tx) => unknown) => run(tx)
		}
	};
});
vi.mock('../../src/Clan/Controller/memberHasRight.controller.js', () => ({ memberHasRight: mocks.memberHasRight }));

vi.mock('../../src/Events/Service/eventTracking.service.js', () => ({ getEventEdition: () => 2026 }));
vi.mock('../../src/GameEvent/Service/gameEvent.service.js', () => ({
	getGameEventDateRange: () => null,
	getActiveGameEvents: mocks.activeGameEvents
}));

describe('clan names in event rankings', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.activeGameEvents.mockReturnValue([{ event: 'event' }]);
		mocks.trackingFind.mockResolvedValue([
			{ clanId: 1, clanName: 'Old name', clanLangs: ['fr'], total: 30 },
			{ clanId: 2, clanName: 'Gone clan', clanLangs: ['en'], total: 10 }
		]);
		mocks.trackingCount.mockResolvedValue(2);
		mocks.clanFindMany.mockResolvedValue([{ id: 1, name: 'New name', langs: ['es'] }]);
	});

	it('shows a renamed clan under its current name and languages', async () => {
		const { ranking } = await getClanEventRanking('event', 1, 50, 2026);
		expect(ranking.map(row => [row.clanName, row.languages])).toEqual([
			['New name', ['es']],
			// A clan that no longer exists keeps the name it was stored with.
			['Gone clan', ['en']]
		]);
	});

	it('keeps the stored clan name for older editions', async () => {
		const { ranking } = await getClanEventRanking('event', 1, 50, 2025);
		expect(ranking[0]?.clanName).toBe('Old name');
		expect(mocks.clanFindMany).not.toHaveBeenCalled();
	});

	it('renaming a clan also renames it in the event rankings', async () => {
		mocks.memberHasRight.mockResolvedValue(true);
		mocks.clanFindUnique.mockResolvedValue({ name: 'Old name' });
		mocks.clanUpdate.mockResolvedValue({ id: 1, name: 'New name' });
		const reply = { send: vi.fn() };
		await updateClanName(
			{ params: { clanId: '1' }, body: { name: 'New name' }, user: { id: 'leader' } } as never,
			reply as never
		);
		expect(mocks.trackingUpdateMany).toHaveBeenCalledWith({
			where: { clanId: 1, edition: 2026, eventId: { in: ['event'] } },
			data: { clanName: 'New name' }
		});
	});
});
