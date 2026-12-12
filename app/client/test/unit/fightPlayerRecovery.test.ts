import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import FightBounce from '../../src/components/fight/FightBounce.vue';
import FightPage from '../../src/pages/FightPage.vue';
import { dinozStore } from '../../src/store/dinozStore.js';
import { localStore } from '../../src/store/localStore.js';
import { sessionStore } from '../../src/store/sessionStore.js';
import { userStore } from '../../src/store/userStore.js';

const renderer = vi.hoisted(() => ({
	instances: [] as { onFightEnd?: () => void }[],
	destroy: vi.fn(),
	getDisplay: vi.fn()
}));

vi.mock('@eternaltwin/dinorpg_animations', () => ({
	Fight: class {
		constructor() {
			renderer.instances.push(this);
		}
		onFightEnd?: () => void;
		getDisplay = renderer.getDisplay;
		destroy = renderer.destroy;
	}
}));

const route = { fullPath: '/fight/1?returnTo=2', params: { dinozId: '1' }, query: { returnTo: '2' }, hash: '' };
const settledFight: FightResult = {
	fighters: [
		{
			id: 1,
			type: FighterType.DINOZ,
			name: 'Brizna',
			display: 'dinoz:demo',
			attacker: true,
			maxHp: 100,
			startingHp: 100,
			energy: 100,
			maxEnergy: 100,
			energyRecovery: 1
		}
	],
	history: [{ action: 'arrive', fid: 1 }],
	result: true,
	goldEarned: 100,
	xpEarned: 12,
	levelUp: false,
	totalHpLost: 8,
	hpLost: [{ id: 1, hpLost: 8 }],
	itemsUsed: [],
	place: PlaceEnum.DINOVILLE
};

const boundHash = '#fight-receipt=ordinary:1:c528edba-34b5-4122-8f66-d020e4142703';
const otherHash = '#fight-receipt=ordinary:1:c528edba-34b5-4122-8f66-d020e4142704';
const binding = { userId: 'owner', hash: boundHash };

interface RenderOptions {
	fight?: FightResult;
	skip?: boolean;
	hasReceipt?: boolean;
	hash?: string;
	receiptBinding?: typeof binding;
	userId?: string;
	dinozId?: string;
}

function renderPage({
	fight = settledFight,
	skip = false,
	hasReceipt = true,
	hash = '',
	receiptBinding,
	userId = binding.userId,
	dinozId = route.params.dinozId
}: RenderOptions = {}) {
	const pinia = createPinia();
	setActivePinia(pinia);
	const session = sessionStore();
	const dinoz = dinozStore();
	dinoz.setDinozList([
		{ id: 1, life: 92 },
		{ id: 2, life: 95 }
	] as DinozFiche[]);
	localStore().setSkipFightAnimation(skip);
	userStore().id = userId;
	if (hasReceipt) session.setFightResult(fight, receiptBinding);
	const refreshMenu = vi.spyOn(dinoz, 'refreshDinozMenu').mockResolvedValue(undefined);
	const refreshGold = vi.fn().mockResolvedValue(undefined);
	const replace = vi.fn().mockResolvedValue(undefined);
	const toast = vi.fn();
	const wrapper = mount(FightPage, {
		global: {
			plugins: [pinia],
			mocks: {
				$route: { ...route, hash, params: { dinozId } },
				$router: { replace },
				$refreshGold: refreshGold,
				$toast: { open: toast },
				$t: (key: string) => key
			},
			stubs: { FightBounce: true, TitleHeader: true }
		}
	});
	return { wrapper, session, dinoz, refreshMenu, refreshGold, replace, toast };
}

async function waitForMount() {
	await vi.dynamicImportSettled();
	await flushPromises();
}

describe('fight player recovery', () => {
	beforeEach(() => {
		window.sessionStorage.clear();
		renderer.instances.length = 0;
		renderer.getDisplay.mockReset().mockImplementation(() => document.createElement('canvas'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	it('loads automatically and shows the original settled recap when playback ends', async () => {
		const { wrapper, session } = renderPage();
		expect(wrapper.find('.spinner').exists()).toBe(true);
		await waitForMount();
		expect(wrapper.find('#pixiCanvas canvas').exists()).toBe(true);
		expect(wrapper.find('.spinner').exists()).toBe(false);
		expect(wrapper.findComponent(FightBounce).exists()).toBe(false);
		renderer.instances[0]!.onFightEnd?.();
		await flushPromises();
		expect(wrapper.getComponent(FightBounce).props('fight')).toBe(session.getFightResult);
		wrapper.unmount();
		expect(renderer.destroy).toHaveBeenCalledTimes(1);
	});

	it('keeps the result and releases partially mounted players after a failed retry and a successful retry', async () => {
		renderer.getDisplay
			.mockImplementationOnce(() => {
				throw new Error('first canvas failure');
			})
			.mockImplementationOnce(() => {
				throw new Error('second canvas failure');
			});
		const { wrapper, session, refreshGold, refreshMenu } = renderPage();
		const receipt = session.getFightResult;
		await waitForMount();
		expect(wrapper.find('[role="alert"]').exists()).toBe(true);
		expect(wrapper.find('#pixiCanvas canvas').exists()).toBe(false);
		expect(wrapper.getComponent(FightBounce).props('fight')).toBe(receipt);
		expect(renderer.destroy).toHaveBeenCalledTimes(1);

		const retryButton = () => wrapper.get('.fight-player-actions button');
		await retryButton().trigger('click');
		await waitForMount();
		expect(wrapper.find('[role="alert"]').exists()).toBe(true);
		expect(wrapper.getComponent(FightBounce).props('fight')).toBe(receipt);
		expect(renderer.destroy).toHaveBeenCalledTimes(2);

		await retryButton().trigger('click');
		await waitForMount();
		expect(wrapper.find('#pixiCanvas canvas').exists()).toBe(true);
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(wrapper.getComponent(FightBounce).props('fight')).toBe(receipt);
		expect(refreshGold).not.toHaveBeenCalled();
		expect(refreshMenu).not.toHaveBeenCalled();
		wrapper.unmount();
		expect(renderer.destroy).toHaveBeenCalledTimes(3);
	});

	it('shows the confirmed recap with a safe exit when the history cannot be played', async () => {
		const { wrapper, session, replace, dinoz, refreshGold, refreshMenu } = renderPage({
			fight: { ...settledFight, history: [] }
		});
		expect(wrapper.getComponent(FightBounce).props('fight')).toBe(session.getFightResult);
		expect(wrapper.findAll('.fight-player-actions button')).toHaveLength(1);
		await wrapper.get('.fight-player-actions button').trigger('click');
		expect(replace).toHaveBeenCalledWith({ name: 'DinozPage', params: { id: 2 } });
		wrapper.unmount();
		expect(session.getFightResult).toBeUndefined();
		expect(dinoz.getDinoz(1)?.life).toBe(92);
		expect(refreshGold).toHaveBeenCalledTimes(1);
		expect(refreshMenu).toHaveBeenCalledWith({ silent: true }, { force: true });
	});

	it('preserves a malformed cached receipt for review without mounting a summary or player', async () => {
		const malformed = { result: true } as FightResult;
		const { wrapper, session, replace } = renderPage({ fight: malformed, skip: true });
		await waitForMount();
		expect(wrapper.get('[role="alert"]').text()).toBe('fight.playerRecovery.receiptReview');
		expect(wrapper.findComponent(FightBounce).exists()).toBe(false);
		expect(renderer.instances).toHaveLength(0);
		await wrapper.get('.fight-player-recovery button').trigger('click');
		expect(replace).toHaveBeenCalledWith({ name: 'DinozPage', params: { id: 2 } });
		wrapper.unmount();
		expect(session.getFightResult).toEqual(malformed);
	});

	it('returns to an owned Dinoz without synthesizing a recap when no receipt is available', () => {
		const { wrapper, replace, toast, refreshMenu } = renderPage({ hasReceipt: false });
		expect(wrapper.findComponent(FightBounce).exists()).toBe(false);
		expect(wrapper.find('[role="alert"]').exists()).toBe(false);
		expect(replace).toHaveBeenCalledWith({ name: 'DinozPage', params: { id: 2 } });
		expect(toast).toHaveBeenCalledWith({ message: 'toast.viewFight', type: 'error' });
		wrapper.unmount();
		expect(refreshMenu).not.toHaveBeenCalled();
	});

	it('shows a cached recap only when the explicit receipt reference and owner match', () => {
		const { wrapper, session, replace } = renderPage({ hash: boundHash, receiptBinding: binding, skip: true });
		expect(wrapper.getComponent(FightBounce).props('fight')).toBe(session.getFightResult);
		expect(replace).not.toHaveBeenCalled();
		wrapper.unmount();
		expect(session.getFightResult).toBeUndefined();
	});

	it.each<RenderOptions>([
		{ hash: boundHash },
		{ hash: otherHash, receiptBinding: binding },
		{ hash: boundHash, receiptBinding: binding, userId: 'another-owner' },
		{ hash: boundHash, receiptBinding: binding, dinozId: '2' },
		{ hash: '#fight-receipt=malformed', receiptBinding: binding }
	])('sends an unbound explicit receipt to the read-only recovery page', options => {
		const { wrapper, session, replace } = renderPage({ skip: true, ...options });
		const previous = session.getFightResult;
		expect(wrapper.findComponent(FightBounce).exists()).toBe(false);
		expect(replace).toHaveBeenCalledWith({ name: 'FightReceiptPage', hash: options.hash });
		wrapper.unmount();
		expect(session.getFightResult).toBe(previous);
	});

	it('does not use a bound receipt when the link has no reference', () => {
		const { wrapper, session } = renderPage({ receiptBinding: binding, skip: true });
		expect(wrapper.findComponent(FightBounce).exists()).toBe(false);
		wrapper.unmount();
		expect(session.getFightResult).toBeDefined();
	});

	it('honors the skip setting and permits a one-time visual retry after a full reload', async () => {
		const skipped = renderPage({ skip: true });
		expect(skipped.wrapper.getComponent(FightBounce).props('canShowAnimation')).toBe(true);
		expect(skipped.wrapper.find('.spinner').exists()).toBe(false);
		skipped.wrapper.unmount();

		window.sessionStorage.setItem('fightAnimationRetry', route.fullPath);
		const resumed = renderPage({ skip: true });
		expect(window.sessionStorage.getItem('fightAnimationRetry')).toBeNull();
		await waitForMount();
		expect(resumed.wrapper.find('#pixiCanvas canvas').exists()).toBe(true);
		expect(resumed.wrapper.getComponent(FightBounce).props('canShowAnimation')).toBe(false);
		resumed.wrapper.unmount();
	});
});
