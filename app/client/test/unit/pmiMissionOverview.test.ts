import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import type { PmiMissionAccountOverview, PmiMissionGroup } from '@dinorpg/core/models/missions/missionResponse.js';
import { Reward, rewardList } from '@dinorpg/core/models/rewards/rewardList.js';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';

import pmiMissionBookUrl from '../../src/assets/icons/pmi_mission_book.svg';
import EpicRewardsCard from '../../src/components/account/EpicRewardsCard.vue';
import PmiMissionRewards from '../../src/components/missions/PmiMissionRewards.vue';
import PmiNavigationLink from '../../src/components/missions/PmiNavigationLink.vue';
import de from '../../src/i18n/locales/DE.json';
import en from '../../src/i18n/locales/EN.json';
import es from '../../src/i18n/locales/ES.json';
import fr from '../../src/i18n/locales/FR.json';
import PmiMissionOverviewPage from '../../src/pages/PmiMissionOverviewPage.vue';
import { getImgURL } from '../../src/utils/getImgURL.js';

const { getPmiAccountOverview, getPmiOverview } = vi.hoisted(() => ({
	getPmiAccountOverview: vi.fn(),
	getPmiOverview: vi.fn()
}));
const user = reactive({
	id: 'account',
	hasPMI: true,
	hasReward(reward: Reward) {
		return reward === Reward.PMI && this.hasPMI;
	}
});

vi.mock('../../src/store/userStore.js', () => ({ userStore: () => user }));
vi.mock('../../src/services/mission.service.js', () => ({ MissionService: { getPmiAccountOverview, getPmiOverview } }));
enableAutoUnmount(afterEach);

const firstDinoz = {
	id: 1,
	name: 'Amatista',
	display: 'first-display',
	frozen: false,
	counts: { completed: 2, inProgress: 1, available: 2, total: 5 }
};
const secondDinoz = {
	id: 2,
	name: 'Obsidiana',
	display: 'second-display',
	frozen: true,
	counts: { completed: 1, inProgress: 0, available: 2, total: 3 }
};
const overview: PmiMissionAccountOverview = {
	counts: { completed: 3, inProgress: 1, available: 4, total: 8 },
	dinoz: [firstDinoz, secondDinoz]
};

const fixtureGroups: PmiMissionGroup[] = [
	{
		group: 'bob',
		npcNameKey: 'npc.baoBob.name',
		placeId: 1,
		missions: [
			{
				key: 'done',
				nameKey: 'pmi.rewards.nominal',
				status: 'COMPLETED',
				currentStep: null,
				rewards: {
					nominal: [{ type: 'XP', value: 25 }],
					received: [
						{ type: 'XP', value: 21 },
						{ type: 'GOLD', value: 82 }
					]
				}
			},
			{ key: 'working', nameKey: 'pmi.status.IN_PROGRESS', status: 'IN_PROGRESS', currentStep: 2 },
			{ key: 'available', nameKey: 'pmi.status.AVAILABLE', status: 'AVAILABLE', currentStep: null }
		]
	}
];

const messages = { ES: es, FR: fr, EN: en, DE: de };

async function createPmiRouter(path: string) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/missions', name: 'PmiMissionOverview', component: PmiMissionOverviewPage },
			{ path: '/missions/:id', name: 'PmiMissionDetail', component: PmiMissionOverviewPage },
			{ path: '/dinoz/:id', name: 'DinozPage', component: { template: '<div />' } }
		]
	});
	await router.push(path);
	return router;
}

async function open(path = '/missions') {
	const router = await createPmiRouter(path);
	const page = mount(PmiMissionOverviewPage, {
		global: {
			plugins: [router, createI18n({ locale: 'ES', fallbackLocale: 'ES', messages })],
			stubs: {
				TitleHeader: true,
				PmiDinozThumbnail: {
					props: ['display', 'frozen'],
					template: '<span data-thumbnail :data-display="display" :data-frozen="frozen" />'
				}
			}
		}
	});
	await flushPromises();
	return { router, page };
}

beforeEach(() => {
	user.id = 'account';
	user.hasPMI = true;
	getPmiAccountOverview.mockReset().mockResolvedValue(overview);
	getPmiOverview.mockReset().mockResolvedValue(fixtureGroups);
});

it('keeps PMI reward 17 in collections and presents the original PMI-FIX-01 SVG in both reward surfaces', () => {
	expect(rewardList[17]).toMatchObject({ name: 'pmi', displayed: true });
	const card = mount(EpicRewardsCard, {
		props: { epicRewards: [Reward.PMI], isOwner: true },
		global: {
			stubs: { Tippy: { template: '<div><slot /></div>' } },
			mocks: { $t: (key: string) => key, getImgURL }
		}
	});
	expect(card.get('img[alt="pmi"]').attributes('src')).toBe(pmiMissionBookUrl);
	expect(getImgURL('achievements', 'pmi')).toBe(pmiMissionBookUrl);
	expect(getImgURL('icons', 'info_button')).not.toBe(pmiMissionBookUrl);
});

it.each([
	['ES', 'Misiones de mis Dinos'],
	['FR', 'Missions de mes Dinoz'],
	['EN', 'My Dinoz’s quests'],
	['DE', 'Missionen meiner Dinoz']
] as const)('renders the same authenticated navigation in both menus in %s', async (locale, label) => {
	const router = await createPmiRouter('/missions');
	for (const placement of ['desktop', 'mobile'] as const) {
		const nav = mount(PmiNavigationLink, {
			props: { placement },
			global: { plugins: [router, createI18n({ locale, fallbackLocale: 'ES', messages })] }
		});
		const link = nav.get(`[data-testid="pmi-nav-${placement}"]`);
		expect(link.text()).toBe(label);
		expect(link.attributes('href')).toBe('/missions');
		expect(link.get('img').attributes('alt')).toBe('');
		user.hasPMI = false;
		await flushPromises();
		expect(nav.find('a').exists()).toBe(false);
		user.hasPMI = true;
		await flushPromises();
	}
});

it('displays dynamic counts and distinct detail and profile routes including the frozen Dinoz', async () => {
	const { page } = await open();
	expect(getPmiAccountOverview).toHaveBeenCalledTimes(1);
	expect(getPmiOverview).not.toHaveBeenCalled();
	expect(page.get('[data-testid="pmi-overview"]').text()).toContain('3 de 8');
	const [first, second] = page.findAll('[data-testid="pmi-dinoz-row"]');
	expect(first.text()).toContain('2 de 5');
	expect(second.text()).toContain('1 de 3');
	expect(second.text()).toContain('Congelado');
	expect(second.get('[data-thumbnail]').attributes()).toMatchObject({
		'data-display': secondDinoz.display,
		'data-frozen': 'true'
	});
	expect(second.get('[data-testid="pmi-dinoz-detail"]').attributes('href')).toBe('/missions/2');
	expect(second.get('[data-testid="pmi-dinoz-profile"]').attributes('href')).toBe('/dinoz/2');
});

it('shows the account empty state without querying any Dinoz detail', async () => {
	getPmiAccountOverview.mockResolvedValue({
		counts: { completed: 0, inProgress: 0, available: 0, total: 0 },
		dinoz: []
	});
	const { page } = await open();
	expect(page.text()).toContain('Tu cuenta no tiene Dinoz.');
	expect(page.findAll('[data-testid="pmi-dinoz-row"]')).toHaveLength(0);
	expect(getPmiOverview).not.toHaveBeenCalled();
});

it('shows completed rewards and an actual receipt in the detail with only read-only navigation', async () => {
	const { page } = await open('/missions/2');
	expect(getPmiOverview).toHaveBeenCalledOnce();
	expect(getPmiOverview).toHaveBeenCalledWith(2, expect.any(AbortSignal));
	expect(page.get('h1').text()).toBe('Misiones de Obsidiana');
	expect(page.get('[data-testid="pmi-return"]').attributes('href')).toBe('/missions');
	const detail = page.get('[data-testid="pmi-detail"]');
	expect(detail.text()).toContain('1 de 3');
	expect(detail.text()).toContain('Paso 2');
	expect(detail.findAll('[data-testid="pmi-rewards"]')).toHaveLength(1);
	expect(detail.get('summary').attributes('aria-label')).toBe('Recompensas de Recompensa nominal');
	expect(detail.findAll('ul > li > .mission-summary')).toHaveLength(3);
	expect(detail.get('details').element.open).toBe(false);
	expect(detail.get('details').text()).toContain('25 XP');
	expect(detail.get('details').text()).toContain('21 XP');
	expect(detail.get('details').text()).toContain('82 monedas de oro');
	expect(detail.findAll('button')).toHaveLength(0);
});

it('localizes catalog names and distinguishes a missing receipt from an empty confirmed receipt', async () => {
	const nominal = [
		{ type: 'ITEM', itemKey: '1', quantity: 2 },
		{ type: 'INGREDIENT', ingredientKey: 'graine_de_devoreuse', quantity: 1 },
		{ type: 'COLLECTION', collectionKey: 'pmi' },
		{ type: 'ITEM', itemKey: 'unrecognized_item', quantity: 3 }
	] as const;
	const rewards = mount(PmiMissionRewards, {
		props: { missionName: 'Misiones', rewards: { nominal: [...nominal], received: null } },
		global: { plugins: [createI18n({ locale: 'ES', fallbackLocale: 'ES', messages })] }
	});
	expect(rewards.text()).toContain('2 × Poción de la Bruja Lola');
	expect(rewards.text()).toContain('1 × Semilla de la Devorosa');
	expect(rewards.text()).toContain('Pequeño Misionero Ilustrado');
	expect(rewards.text()).not.toContain('unrecognized_item');
	expect(rewards.text()).toContain('El historial disponible no acredita qué se recibió.');
	await rewards.setProps({ rewards: { nominal: [], received: [] } });
	expect(rewards.text()).toContain('El registro no contiene recompensas para mostrar.');
	expect(rewards.text()).not.toContain('El historial disponible no acredita qué se recibió.');
});

it('makes no query when the account lacks the PMI reward, including a direct detail URL', async () => {
	user.hasPMI = false;
	const { page } = await open('/missions/2');
	expect(getPmiAccountOverview).not.toHaveBeenCalled();
	expect(getPmiOverview).not.toHaveBeenCalled();
	expect(page.get('[data-testid="pmi-unavailable"]').text()).toContain('Necesitas el Pequeño Misionero Ilustrado');
});

it('does not request a foreign Dinoz or interpret a malformed route ID as a valid one', async () => {
	const { page, router } = await open('/missions/87');
	expect(getPmiOverview).not.toHaveBeenCalled();
	expect(page.get('[data-testid="pmi-unavailable"]').exists()).toBe(true);
	getPmiAccountOverview.mockClear();
	await router.push('/missions/1e0');
	await flushPromises();
	expect(getPmiAccountOverview).not.toHaveBeenCalled();
	expect(getPmiOverview).not.toHaveBeenCalled();
	expect(page.get('[data-testid="pmi-unavailable"]').exists()).toBe(true);
});

it('ignores an obsolete account overview after authentication changes even if the old request resolves', async () => {
	const old = Promise.withResolvers<PmiMissionAccountOverview>();
	getPmiAccountOverview.mockReturnValueOnce(old.promise);
	const { page } = await open();
	const signal = getPmiAccountOverview.mock.calls[0][0] as AbortSignal;
	getPmiAccountOverview.mockResolvedValue({ counts: secondDinoz.counts, dinoz: [secondDinoz] });
	user.id = 'other-account';
	await flushPromises();
	old.resolve(overview);
	await flushPromises();
	expect(signal.aborted).toBe(true);
	expect(page.get('[data-testid="pmi-overview"]').text()).toContain('Obsidiana');
	expect(page.text()).not.toContain('Amatista');
});

it('ignores an obsolete detail response while changing Dinoz even when the transport resolves it', async () => {
	const old = Promise.withResolvers<PmiMissionGroup[]>();
	getPmiOverview.mockReturnValueOnce(old.promise).mockResolvedValueOnce([]);
	const { page, router } = await open('/missions/1');
	const signal = getPmiOverview.mock.calls[0][1] as AbortSignal;
	await router.push('/missions/2');
	await flushPromises();
	old.resolve(fixtureGroups);
	await flushPromises();
	expect(signal.aborted).toBe(true);
	expect(page.get('h1').text()).toBe('Misiones de Obsidiana');
	expect(page.get('[data-testid="pmi-detail"]').text()).toContain('No hay misiones que mostrar.');
	expect(page.find('[data-testid="pmi-rewards"]').exists()).toBe(false);
});

it('packages the exact lossless Antraxov derivative with its cache-busting hash', () => {
	const webp = readFileSync('public/img/pnj/antraxov.webp');
	expect(createHash('sha256').update(webp).digest('hex')).toBe(
		'2afdbaf3e3ba94c231e64ffd418735a0b7002883c32f2c052b2ecf270a9e72dd'
	);
});
