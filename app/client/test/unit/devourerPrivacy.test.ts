import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { createI18n } from 'vue-i18n';

import DevourerHistoryTab from '../../src/components/common/DevourerHistoryTab.vue';
import MapTab from '../../src/components/common/MapTab.vue';
import es from '../../src/i18n/locales/ES.json';
import type { DevourerTerritoryResponse } from '../../src/services/devourer.service.js';

const service = vi.hoisted(() => ({ getTerritory: vi.fn(), getHistory: vi.fn() }));
const viewer = reactive({ id: 'viewer' });

vi.mock('../../src/services/devourer.service', () => ({
	default: service,
	DevourerService: service
}));
vi.mock('../../src/store/userStore', () => ({ userStore: () => viewer }));
vi.mock('../../src/components/common/WorldMap.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../../src/components/dinoz/DinozAnimation.vue', () => ({
	default: { props: ['display'], template: '<img :src="display" />' }
}));

const east = PlaceEnum.DEVOREUSE_DE_L_EST;
const north = PlaceEnum.DEVOREUSE_DU_NORD;
const west = PlaceEnum.DEVOREUSE_DE_L_OUEST;
const ownerName = 'La Dueña de Nombre Completo';
const myDefenders = [{ id: 17, name: 'Dinoz Privado', level: 41, display: 'own-render-data' }];

function dinozAt(placeId: PlaceEnum): DinozFiche {
	return { placeId, borderPlace: [] } as unknown as DinozFiche;
}

function mapAt(placeId: PlaceEnum) {
	return mount(MapTab, {
		props: { dinozData: dinozAt(placeId) },
		global: {
			plugins: [createI18n({ locale: 'es', messages: { es } })]
		}
	});
}

beforeEach(() => {
	vi.resetAllMocks();
	viewer.id = 'viewer';
});

it.each([east, north, west])('shows the public owner but no slots or models at occupied territory %i', async place => {
	service.getTerritory.mockResolvedValueOnce({ ownerName, attacksLeft: 2 });
	const map = mapAt(place);
	await flushPromises();
	expect(service.getTerritory).toHaveBeenCalledWith(place);
	expect(map.get('.defenders-title').text()).toBe(`Controlada por ${ownerName}`);
	expect(map.get('.defenders-attacks').text()).toBe('Intentos restantes: 2');
	expect(map.find('.defenders-list').exists()).toBe(false);
	expect(map.find('.defenders-box img').exists()).toBe(false);
	map.unmount();
});

it('shows unoccupied status and attempts even when the territory has no owner', async () => {
	service.getTerritory.mockResolvedValueOnce({ ownerName: null, attacksLeft: 0 });
	const map = mapAt(east);
	await flushPromises();
	expect(map.get('.defenders-title').text()).toBe('Sin ocupante');
	expect(map.get('.defenders-attacks').text()).toBe('Intentos restantes: 0');
	expect(map.find('.defenders-list').exists()).toBe(false);
	map.unmount();
});

it('clears private defenders on account change and ignores a delayed response from another account or territory', async () => {
	service.getTerritory.mockResolvedValueOnce({ ownerName, attacksLeft: 3, myDefenders });
	const map = mapAt(east);
	await flushPromises();
	expect(map.get('.defender-dinoz').text()).toContain('Dinoz Privado');
	expect(map.get('.defender-dinoz').text()).toContain('Nivel 41');
	expect(map.get('.defender-dinoz img').attributes('src')).toBe('own-render-data');

	const delayed = Promise.withResolvers<DevourerTerritoryResponse>();
	service.getTerritory.mockReturnValueOnce(delayed.promise);
	await map.setProps({ dinozData: dinozAt(north) });
	service.getTerritory.mockResolvedValueOnce({ ownerName, attacksLeft: 1 });
	viewer.id = 'other-account';
	await nextTick();
	expect(map.find('.defenders-list').exists()).toBe(false);
	delayed.resolve({ ownerName, attacksLeft: 2, myDefenders });
	await flushPromises();
	expect(map.find('.defenders-list').exists()).toBe(false);
	expect(map.text()).not.toContain('Dinoz Privado');
	expect(map.get('.defenders-attacks').text()).toBe('Intentos restantes: 1');
	map.unmount();
});

it('shows public journal metadata without issuing a link and clears a former participant’s replay on account change', async () => {
	const fight = {
		createdDate: '2026-12-05T00:00:00.000Z',
		result: true,
		leftUser: null,
		rightUser: null
	};
	service.getHistory.mockResolvedValueOnce({ total: 1, fights: [{ ...fight, id: 'old-archive' }] });
	const journal = mount(DevourerHistoryTab, {
		props: { dinozData: dinozAt(east) },
		global: {
			plugins: [createI18n({ locale: 'es', messages: { es } })],
			stubs: { RouterLink: { props: ['to'], template: '<a :href="to.params.archive"><slot /></a>' } },
			mocks: { getImgURL: (_: string, image: string) => image, formatContent: (text: string) => text },
			directives: { tippy: () => {} }
		}
	});
	await flushPromises();
	expect(journal.get('.icons a').attributes('href')).toBe('old-archive');

	service.getHistory.mockResolvedValueOnce({ total: 1, fights: [fight] });
	viewer.id = 'new-viewer';
	await flushPromises();
	expect(journal.get('th').text()).toBe('Fecha (UTC)');
	expect(journal.get('time').attributes('datetime')).toBe(fight.createdDate);
	expect(journal.find('.icons').exists()).toBe(false);
	journal.unmount();
});
