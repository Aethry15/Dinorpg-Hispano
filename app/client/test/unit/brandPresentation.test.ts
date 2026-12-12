import { GameTheme } from '@dinorpg/core/models/game/gameEvents.js';
import type { PublicBrandVariant } from '@dinorpg/core/models/game/publicGameConfig.js';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';

import BrandLogo from '../../src/components/common/BrandLogo.vue';
import AuthMenu from '../../src/components/tools/AuthMenu.vue';
import { usePublicBrand } from '../../src/composables/usePublicBrand';
import { brandLogos, restoredBrandHeaders } from '../../src/config/brandAssets';
import { getGameTheme } from '../../src/config/gameTheme.config';
import eventBus from '../../src/events';
import de from '../../src/i18n/locales/DE.json';
import en from '../../src/i18n/locales/EN.json';
import es from '../../src/i18n/locales/ES.json';
import fr from '../../src/i18n/locales/FR.json';
import HomePage from '../../src/pages/HomePage.vue';
import MainPage from '../../src/pages/MainPage.vue';
import { UserService } from '../../src/services';

const theme = reactive<{ theme: GameTheme }>({ theme: GameTheme.DEFAULT });
vi.mock('../../src/store/gameConfigStore', () => ({ gameConfigStore: () => theme }));
vi.mock('../../src/store/userStore', () => ({ userStore: () => ({ isLogged: false }) }));
vi.mock('../../src/components/fight/FightAnimation.vue', () => ({ default: { template: '<div />' } }));
enableAutoUnmount(afterEach);

const locales = { ES: es, FR: fr, EN: en, DE: de };
const i18n = () => createI18n({ locale: 'ES', fallbackLocale: 'ES', messages: locales });
const brandResponse = (variant: string) => Response.json({ variant });
const endpoints = vi.fn<typeof fetch>();

beforeEach(() => {
	theme.theme = GameTheme.DEFAULT;
	endpoints.mockReset().mockResolvedValue(brandResponse('classic'));
	vi.stubGlobal('fetch', endpoints);
	vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each(Object.keys(brandLogos) as PublicBrandVariant[])(
	'renders the approved %s wordmark with the same masthead and gem dimensions',
	async variant => {
		const logo = mount(BrandLogo);
		const gem = logo.get('.brand-gem').attributes('src');
		await logo.setProps({ variant });
		expect(logo.attributes()).toMatchObject({ role: 'img', 'aria-label': 'DinoLegado', 'data-variant': variant });
		expect(logo.get('.wordmark').attributes()).toMatchObject({
			src: brandLogos[variant],
			alt: '',
			width: '2170',
			height: '725'
		});
		expect(logo.get('.brand-gem').attributes()).toMatchObject({ src: gem, alt: '', width: '237', height: '275' });
	}
);

async function mountGameHeader() {
	const BlankPage = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ name: 'Start', path: '/start', component: BlankPage },
			// Guests are sent to the home page by the logo.
			{ name: 'HomePage', path: '/', component: BlankPage },
			{ name: 'NewsPage', path: '/news', component: BlankPage }
		]
	});
	await router.push('/start');
	const header = mount(MainPage, {
		global: {
			plugins: [router, i18n()],
			stubs: { LeftPanel: true, TutorialObjective: true, TutorialHelpers: true }
		}
	});
	await flushPromises();
	return { header, router };
}

it('keeps the Easter background and navigates through the named News link while the server selects Christmas', async () => {
	theme.theme = GameTheme.EASTER;
	endpoints.mockResolvedValueOnce(brandResponse('christmas'));
	const { header, router } = await mountGameHeader();
	expect(header.get('.mainpage-header').attributes('data-brand-header')).toBe('restored');
	expect(header.get('.mainpage-header').classes()).not.toContain('has-historical-motif');
	expect(header.get('[data-testid="brand-wordmark"]').attributes('data-variant')).toBe('christmas');
	expect(header.get('.wordmark').attributes('src')).toContain('logo-christmas-r1.png');
	expect(header.get('.mainpage').element.getAttribute('style')).toContain(restoredBrandHeaders[GameTheme.EASTER]);
	expect(header.get('.mainpage').element.getAttribute('style')).toContain(getGameTheme(GameTheme.EASTER).footer);
	const link = header.get('[data-testid="brand-home-link"]');
	expect(link.attributes()).toMatchObject({ href: '/news', 'aria-label': 'DinoLegado – Noticias' });
	await link.trigger('click', { button: 0 });
	await flushPromises();
	expect(router.currentRoute.value.name).toBe('NewsPage');
});

it.each([
	[GameTheme.APRIL_FOOLS, 'header-april-r1.png'],
	[GameTheme.BASTILLE_DAY, 'header-bastille-r1.png'],
	[GameTheme.VALENTINE, 'header-valentine-r1.png']
] as const)(
	'places one link and gem below the restored %s raster and keeps the server variant',
	async (gameTheme, asset) => {
		theme.theme = gameTheme;
		endpoints.mockResolvedValueOnce(brandResponse('anniversary'));
		const { header } = await mountGameHeader();
		expect(header.get('.mainpage-header').classes()).toContain('has-historical-motif');
		expect(header.get('.mainpage-header').attributes('data-brand-header')).toBe('restored');
		const style = header.get('.mainpage').attributes('style');
		expect(style).toContain(asset);
		expect(style).not.toContain(getGameTheme(gameTheme).header);
		expect(header.findAll('[data-testid="brand-home-link"]')).toHaveLength(1);
		const link = header.get('[data-testid="brand-home-link"]');
		expect(link.attributes('href')).toBe('/news');
		expect(link.get('[data-testid="brand-wordmark"]').attributes('data-variant')).toBe('anniversary');
		expect(link.findAll('.brand-gem')).toHaveLength(1);
	}
);

const Query = defineComponent({
	setup() {
		return { variant: usePublicBrand() };
	},
	render() {
		return h('span', this.variant);
	}
});

it('refreshes the brand on focus without credentials, declines unknown variants and falls back on error', async () => {
	endpoints
		.mockResolvedValueOnce(brandResponse('halloween'))
		.mockResolvedValueOnce(brandResponse('anniversary'))
		.mockResolvedValueOnce(brandResponse('__proto__'))
		.mockRejectedValueOnce(new Error('Network offline'));
	const probe = mount(Query);
	expect(probe.text()).toBe('');
	await flushPromises();
	expect(probe.text()).toBe('halloween');
	expect(endpoints).toHaveBeenNthCalledWith(
		1,
		expect.stringMatching(/\/api\/brand$/),
		expect.objectContaining({ credentials: 'omit', cache: 'no-store', signal: expect.any(AbortSignal) })
	);
	window.dispatchEvent(new Event('focus'));
	await flushPromises();
	expect(probe.text()).toBe('anniversary');
	window.dispatchEvent(new Event('focus'));
	await flushPromises();
	expect(probe.text()).toBe('classic');
	window.dispatchEvent(new Event('focus'));
	await flushPromises();
	expect(probe.text()).toBe('classic');
});

it('revalidates a visible open tab and recovers when a refresh does not respond', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
	endpoints
		.mockResolvedValueOnce(brandResponse('halloween'))
		.mockImplementationOnce((_input, options) => {
			return new Promise<never>((_resolve, reject) => {
				options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
			});
		})
		.mockResolvedValueOnce(brandResponse('christmas'));
	const probe = mount(Query);
	await flushPromises();
	expect(probe.text()).toBe('halloween');
	await vi.advanceTimersByTimeAsync(60_000);
	expect(endpoints).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(5_000);
	expect(probe.text()).toBe('classic');
	window.dispatchEvent(new Event('focus'));
	await flushPromises();
	expect(probe.text()).toBe('christmas');
});

it('drops concurrent refreshes and cancels an in-flight request when the view closes', async () => {
	let signal: AbortSignal | null | undefined;
	endpoints.mockImplementation((_input, options) => {
		signal = options?.signal;
		return new Promise<never>((_resolve, reject) => {
			signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
		});
	});
	const probe = mount(Query);
	window.dispatchEvent(new Event('focus'));
	document.dispatchEvent(new Event('visibilitychange'));
	expect(endpoints).toHaveBeenCalledOnce();
	probe.unmount();
	await flushPromises();
	expect(signal?.aborted).toBe(true);
	window.dispatchEvent(new Event('focus'));
	document.dispatchEvent(new Event('visibilitychange'));
	expect(endpoints).toHaveBeenCalledOnce();
});

it('keeps the classic mark and original menu actions and restores the home tab title', () => {
	const home = mount(HomePage, {
		global: {
			plugins: [i18n()],
			stubs: { FightAnimation: true, PterozFlock: true }
		}
	});
	expect(home.get('[data-testid="brand-wordmark"]').attributes('data-variant')).toBe('classic');
	expect(home.get('.homepage-slogan').text()).toBe('La aventura continúa');
	expect(home.get('.homepage-banner').attributes()).toMatchObject({ alt: '', width: '1536', height: '1024' });
	// Signing in lives in the top bar: the home menu only links to public pages.
	expect(home.get('.homepage-menu').text()).toContain(es.homepage.news);
	expect(home.get('.homepage-menu').text()).not.toContain(es.homepage.connexion);
	expect(document.title).toBe(es.pageTitle.default);
	expect(endpoints).not.toHaveBeenCalled();
});

it('keeps the original login and registration controls visible alongside the classic logo', async () => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ name: 'RulesPage', path: '/rules', component: { template: '<div />' } }]
	});
	await router.push('/rules');
	const auth = mount(AuthMenu, { global: { plugins: [router, i18n()] } });
	expect(auth.find('[data-testid="brand-wordmark"]').exists()).toBe(false);
	eventBus.emit('authMenu', { show: true, mode: 'register' });
	await flushPromises();
	expect(auth.get('[data-testid="brand-wordmark"]').attributes('data-variant')).toBe('classic');
	expect(auth.get('input#name').exists()).toBe(true);
	expect(auth.get('input#password').attributes('type')).toBe('password');
	expect(auth.get('input[type="checkbox"]').exists()).toBe(true);
	expect(auth.get('button[type="submit"]').attributes()).toHaveProperty('disabled');
	eventBus.emit('authMenu', { show: true, mode: 'login' });
	await flushPromises();
	expect(auth.get('[data-testid="brand-wordmark"]').attributes('data-variant')).toBe('classic');
	expect(auth.get('input#password').exists()).toBe(true);
	expect(auth.find('input[type="checkbox"]').exists()).toBe(false);
	expect(endpoints).not.toHaveBeenCalled();
});

it('shows beta capacity for a closed registration without showing the signup form', async () => {
	const status = vi.spyOn(UserService, 'getAdmissionStatus').mockResolvedValue({
		open: false,
		capacity: 50,
		admitted: 7,
		available: 43
	});
	try {
		const auth = mount(AuthMenu, { global: { plugins: [i18n()] } });
		eventBus.emit('authMenu', { show: true, mode: 'register' });
		await flushPromises();
		expect(auth.get('.admission-seats').text()).toBe(
			'Capacidad total: 50 · Cuentas admitidas: 7 · Cupos disponibles: 43'
		);
		expect(auth.get('[role="status"]').text()).toBe(es.betaAdmission.closed);
		expect(auth.find('section.beta-admission').exists()).toBe(false);
	} finally {
		status.mockRestore();
	}
});
