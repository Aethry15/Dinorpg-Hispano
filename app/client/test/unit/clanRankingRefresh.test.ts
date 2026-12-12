import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';

import ClanRanking from '../../src/components/rankings/ClanRanking.vue';
import ClanTreasureRanking from '../../src/components/rankings/ClanTreasureRanking.vue';
import EventClansRanking from '../../src/components/rankings/EventClansRanking.vue';
import EventPlayersRanking from '../../src/components/rankings/EventPlayersRanking.vue';

const fetch = vi.hoisted(() => vi.fn());
vi.mock('../../src/services', () => ({
	RankingService: { getClanRanking: fetch, getEventClansRanking: fetch, getEventPlayersRanking: fetch }
}));
vi.mock('../../src/utils/errorHandler', () => ({ errorHandler: { handle: vi.fn() } }));
vi.mock('../../src/components/utils/DZUser.vue', () => ({ default: { template: '<span/>' } }));
vi.mock('../../src/components/utils/DZSearch.vue', () => ({ default: { template: '<span/>' } }));
vi.mock('../../src/components/utils/DZDisclaimer.vue', () => ({ default: { template: '<span/>' } }));
vi.mock('../../src/components/modal/UserCard.vue', () => ({ default: { template: '<span/>' } }));

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	fetch.mockReset();
});

it.each([ClanRanking, ClanTreasureRanking, EventClansRanking, EventPlayersRanking])(
	'refreshes the clan name in $name without reloading the page',
	async component => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
		const event = component === EventClansRanking || component === EventPlayersRanking;
		let name = 'Primer Nombre';
		fetch.mockImplementation(async () =>
			event
				? {
						ranking: [{ position: 1, clanId: 1, clanName: name, languages: [], totalKills: 121 }],
						page: 1,
						pageSize: 50
					}
				: [{ clan: { id: 1, name, languages: [], treasureValue: 77 }, totalPoints: 345 }]
		);
		const wrapper = mount(component, {
			props: { pageLoaded: 1, ...(event ? { eventId: 'CHRISTMAS' } : {}) },
			global: {
				directives: { tippy: {} },
				mocks: {
					$t: (s: string) => s,
					$route: { params: { pageLoaded: 1 } },
					getImgURL: () => '/small_gold.webp',
					formatContent: (s: string) => s
				}
			}
		});
		try {
			await flushPromises();
			expect(wrapper.text()).toContain(name);
			name = 'Segundo Nombre';
			await vi.advanceTimersByTimeAsync(30000);
			await flushPromises();
			expect(wrapper.text()).toContain(name);
			expect(fetch.mock.lastCall?.at(-1)).toBe(true);
			hidden.mockReturnValue(true);
			await vi.advanceTimersByTimeAsync(30000);
			expect(fetch).toHaveBeenCalledTimes(2);
			hidden.mockReturnValue(false);
			name = 'Nombre Final';
			document.dispatchEvent(new Event('visibilitychange'));
			await flushPromises();
			expect(wrapper.text()).toContain(name);
			expect(wrapper.text()).not.toContain('Segundo Nombre');
		} finally {
			wrapper.unmount();
		}
		window.dispatchEvent(new Event('focus'));
		await vi.advanceTimersByTimeAsync(30000);
		expect(fetch).toHaveBeenCalledTimes(3);
	}
);
