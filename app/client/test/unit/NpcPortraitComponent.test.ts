import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import AnimatedNPC from '../../src/components/common/AnimatedNPC.vue';
import NpcPortrait from '../../src/components/common/NpcPortrait.vue';

type RuffleWindow = Window & { RufflePlayer?: unknown };

function installRuffle(load: (options: unknown) => Promise<unknown> = () => Promise.resolve()) {
	const loadSpy = vi.fn(load);
	const createPlayer = vi.fn(() => Object.assign(document.createElement('div'), { load: loadSpy }));
	(window as RuffleWindow).RufflePlayer = { newest: () => ({ createPlayer }) };
	return { createPlayer, load: loadSpy };
}

function removeRuffle() {
	delete (window as RuffleWindow).RufflePlayer;
}

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	removeRuffle();
});

describe('NpcPortrait', () => {
	it('1. keeps the traditional animated NPC when image is not set', () => {
		const wrapper = mount(NpcPortrait, {
			props: { gfx: 'joveboze', flashvars: 'frame=speak&background=1' },
			global: { stubs: { AnimatedNPC: true } }
		});
		const animated = wrapper.findComponent(AnimatedNPC);
		expect(animated.exists()).toBe(true);
		expect(animated.props('NPC')).toBe('joveboze');
		expect(wrapper.find('img').exists()).toBe(false);
	});

	it('2. renders a static WebP portrait when image is true', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'frutguard', image: true, flashvars: 'frame=speak' } });
		const img = wrapper.get('img');
		expect(img.attributes('src')).toBe('/img/pnj/frutguard.webp');
		expect(img.attributes('alt')).toBe('');
		expect(img.classes()).not.toContain('npc-portrait__image--loaded');
		expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(false);
		await img.trigger('load');
		expect(img.classes()).toContain('npc-portrait__image--loaded');
	});

	it('3. renders a static portrait without touching Ruffle', async () => {
		const ruffleAccess = vi.fn();
		Object.defineProperty(window, 'RufflePlayer', { configurable: true, get: ruffleAccess });
		const wrapper = mount(NpcPortrait, { props: { gfx: 'grotox', image: true } });
		await flushPromises();
		expect(wrapper.get('img').attributes('src')).toBe('/img/pnj/grotox.webp?v=080ec5bb361f');
		expect(ruffleAccess).not.toHaveBeenCalled();
	});

	it('4. hides the static portrait and its frame when the image fails to load', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'missing', image: true } });
		await wrapper.get('img').trigger('error');
		expect(wrapper.find('.npc-portrait').exists()).toBe(false);
		expect(wrapper.find('img').exists()).toBe(false);
		expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(false);
	});

	it('5. renders nothing, and never loads a SWF, for an invalid static gfx', async () => {
		const ruffle = installRuffle();
		for (const gfx of ['../frutguard', 'a/b', 'a\\b', 'frutguard.webp', '%2e%2e', '']) {
			const wrapper = mount(NpcPortrait, { props: { gfx, image: true } });
			await flushPromises();
			expect(wrapper.find('img').exists()).toBe(false);
			expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(false);
			wrapper.unmount();
		}
		expect(ruffle.createPlayer).not.toHaveBeenCalled();
	});

	it('6. shows the portrait again when gfx changes after an error', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'missing', image: true } });
		await wrapper.get('img').trigger('error');
		expect(wrapper.find('img').exists()).toBe(false);
		await wrapper.setProps({ gfx: 'vegeguard' });
		const img = wrapper.get('img');
		expect(img.attributes('src')).toBe('/img/pnj/vegeguard.webp');
		expect(img.classes()).not.toContain('npc-portrait__image--loaded');
	});

	it('ignores a late error from the previous static portrait after A changes to B', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'portrait-a', image: true } });
		const oldImage = wrapper.get('img');
		await wrapper.setProps({ gfx: 'portrait-b' });
		await oldImage.trigger('error');
		expect(wrapper.get('img').attributes('src')).toBe('/img/pnj/portrait-b.webp');
		expect(wrapper.find('.npc-portrait--static').exists()).toBe(true);
	});

	it('ignores a late load from the previous static portrait after A changes to B', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'portrait-a', image: true } });
		const oldImage = wrapper.get('img');
		await wrapper.setProps({ gfx: 'portrait-b' });
		await oldImage.trigger('load');
		expect(wrapper.get('img').attributes('src')).toBe('/img/pnj/portrait-b.webp');
		expect(wrapper.get('img').classes()).not.toContain('npc-portrait__image--loaded');
	});

	it('ignores events from the first A generation after an A-to-B-to-A sequence', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'portrait-a', image: true } });
		const firstA = wrapper.get('img');
		await wrapper.setProps({ gfx: 'portrait-b' });
		await wrapper.setProps({ gfx: 'portrait-a' });
		await firstA.trigger('error');
		await firstA.trigger('load');
		expect(wrapper.get('img').attributes('src')).toBe('/img/pnj/portrait-a.webp');
		expect(wrapper.find('.npc-portrait--static').exists()).toBe(true);
		expect(wrapper.get('img').classes()).not.toContain('npc-portrait__image--loaded');
	});

	it('ignores a pending static image event after switching to the animated portrait', async () => {
		const wrapper = mount(NpcPortrait, {
			props: { gfx: 'portrait-a', image: true },
			global: { stubs: { AnimatedNPC: true } }
		});
		const oldImage = wrapper.get('img');
		await wrapper.setProps({ image: false });
		await oldImage.trigger('error');
		expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(true);
		expect(wrapper.find('img').exists()).toBe(false);
	});

	it('invalidates a pending static image event on unmount', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'portrait-a', image: true } });
		const oldImage = wrapper.get('img');
		const root = wrapper.element;
		wrapper.unmount();
		expect(root.isConnected).toBe(false);
		await oldImage.trigger('error');
		expect(root.isConnected).toBe(false);
	});

	it('accepts a successful load and ignores a failure from a stale generation', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'portrait-a', image: true } });
		const oldImage = wrapper.get('img');
		await oldImage.trigger('load');
		expect(oldImage.classes()).toContain('npc-portrait__image--loaded');
		await wrapper.setProps({ gfx: 'portrait-b' });
		await oldImage.trigger('error');
		expect(wrapper.find('.npc-portrait--static').exists()).toBe(true);
	});

	it('shows a cached image that is already complete when mounted', async () => {
		const wrapper = mount(NpcPortrait, { props: { gfx: 'cached', image: true } });
		const image = wrapper.get('img').element;
		Object.defineProperties(image, {
			complete: { configurable: true, value: true },
			naturalWidth: { configurable: true, value: 104 },
			currentSrc: { configurable: true, value: '/img/pnj/cached.webp' }
		});
		await flushPromises();
		expect(wrapper.get('img').classes()).toContain('npc-portrait__image--loaded');
	});

	it('7. switches between static and animated portraits', async () => {
		const wrapper = mount(NpcPortrait, {
			props: { gfx: 'filou', image: true, flashvars: 'frame=bla&background=1' },
			global: { stubs: { AnimatedNPC: true } }
		});
		expect(wrapper.find('img').exists()).toBe(true);
		await wrapper.setProps({ image: false });
		expect(wrapper.find('img').exists()).toBe(false);
		expect(wrapper.findComponent(AnimatedNPC).props('NPC')).toBe('filou');
		await wrapper.setProps({ image: true });
		expect(wrapper.get('img').attributes('src')).toBe('/img/pnj/filou.webp');
		expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(false);
	});

	it('7b. resets a failed state when image changes', async () => {
		const wrapper = mount(NpcPortrait, {
			props: { gfx: 'filou', image: true },
			global: { stubs: { AnimatedNPC: true } }
		});
		await wrapper.get('img').trigger('error');
		await wrapper.setProps({ image: false });
		expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(true);
		await wrapper.setProps({ image: true });
		expect(wrapper.find('img').exists()).toBe(true);
	});

	it('8. follows dialog phase changes', async () => {
		const wrapper = mount(NpcPortrait, {
			props: { gfx: 'joveboze', flashvars: 'frame=speak&background=1' },
			global: { stubs: { AnimatedNPC: true } }
		});
		await wrapper.setProps({ gfx: 'joveboze', flashvars: 'frame=angry&background=2' });
		expect(wrapper.findComponent(AnimatedNPC).props('flashvars')).toBe('frame=angry&background=2');
		await wrapper.setProps({ gfx: 'antraxov', image: true });
		expect(wrapper.get('img').attributes('src')).toBe('/img/pnj/antraxov.webp?v=2afdbaf3e3ba');
		await wrapper.setProps({ gfx: null, image: false });
		expect(wrapper.html()).not.toContain('<img');
		expect(wrapper.findComponent(AnimatedNPC).exists()).toBe(false);
	});

	it('9. forwards gfx and flashvars unchanged to Ruffle in the animated branch', async () => {
		const ruffle = installRuffle();
		mount(NpcPortrait, { props: { gfx: 'joveboze', image: false, flashvars: 'frame=speak&background=2' } });
		await flushPromises();
		expect(ruffle.load).toHaveBeenCalledWith({
			url: '/swf/joveboze.swf',
			parameters: { frame: 'speak', background: '2' }
		});
	});

	it('10. keeps the dialog usable when the portrait fails (static image and missing Ruffle)', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const Host = defineComponent({
			props: { gfx: { type: String, required: true }, image: { type: Boolean, required: true } },
			setup(props) {
				const left = ref(false);
				return () =>
					h('div', { class: 'portrait' }, [
						h(NpcPortrait, { gfx: props.gfx, image: props.image, flashvars: 'frame=speak' }),
						h('button', { class: 'leave', onClick: () => (left.value = true) }, 'Salir'),
						left.value ? h('span', { class: 'left' }) : null
					]);
			}
		});
		const staticHost = mount(Host, { props: { gfx: 'missing', image: true } });
		await staticHost.get('img').trigger('error');
		await staticHost.get('button.leave').trigger('click');
		expect(staticHost.find('.left').exists()).toBe(true);

		(window as RuffleWindow).RufflePlayer = {};
		const animatedHost = mount(Host, { props: { gfx: 'joveboze', image: false } });
		await flushPromises();
		expect(animatedHost.find('.swf').exists()).toBe(true);
		await animatedHost.get('button.leave').trigger('click');
		await vi.advanceTimersByTimeAsync(5_000);
		await flushPromises();
		expect(animatedHost.find('.left').exists()).toBe(true);
		expect(animatedHost.find('.swf').exists()).toBe(false);
	});
});

describe('AnimatedNPC error reporting', () => {
	it('emits ruffle-unavailable when Ruffle is not loaded', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		(window as RuffleWindow).RufflePlayer = {};
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'joveboze', flashvars: 'frame=speak' } });
		await flushPromises();
		expect(wrapper.emitted('error')).toBeUndefined();
		await vi.advanceTimersByTimeAsync(5_000);
		await flushPromises();
		expect(wrapper.emitted('error')).toEqual([['ruffle-unavailable']]);
	});

	it('recovers when Ruffle becomes available after mounting', async () => {
		vi.useFakeTimers();
		(window as RuffleWindow).RufflePlayer = {};
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'joveboze', flashvars: 'frame=speak' } });
		await flushPromises();
		expect(wrapper.emitted('error')).toBeUndefined();

		const ruffle = installRuffle();
		await vi.advanceTimersByTimeAsync(100);
		await flushPromises();

		expect(ruffle.createPlayer).toHaveBeenCalledTimes(1);
		expect(ruffle.load).toHaveBeenCalledWith({ url: '/swf/joveboze.swf', parameters: { frame: 'speak' } });
		expect(wrapper.emitted('error')).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not recover after the bounded Ruffle wait expires', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		(window as RuffleWindow).RufflePlayer = {};
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'joveboze' } });
		await flushPromises();
		await vi.advanceTimersByTimeAsync(5_000);
		await flushPromises();

		expect(wrapper.emitted('error')).toEqual([['ruffle-unavailable']]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('cancels the old wait and uses the new gfx when it changes during Ruffle startup', async () => {
		vi.useFakeTimers();
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'old-npc' } });
		await flushPromises();
		await wrapper.setProps({ NPC: 'new-npc' });
		await flushPromises();
		expect(vi.getTimerCount()).toBe(1);

		const ruffle = installRuffle();
		await vi.advanceTimersByTimeAsync(100);
		await flushPromises();

		expect(ruffle.createPlayer).toHaveBeenCalledTimes(1);
		expect(ruffle.load).toHaveBeenCalledWith({ url: '/swf/new-npc.swf', parameters: {} });
		expect(wrapper.emitted('error')).toBeUndefined();
	});

	it('restarts a pending wait when flashvars change and uses the latest parameters', async () => {
		vi.useFakeTimers();
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'joveboze', flashvars: 'frame=old' } });
		await flushPromises();
		await wrapper.setProps({ flashvars: 'frame=new&background=2' });
		await flushPromises();
		expect(vi.getTimerCount()).toBe(1);

		const ruffle = installRuffle();
		await vi.advanceTimersByTimeAsync(100);
		await flushPromises();

		expect(ruffle.createPlayer).toHaveBeenCalledTimes(1);
		expect(ruffle.load).toHaveBeenCalledWith({
			url: '/swf/joveboze.swf',
			parameters: { frame: 'new', background: '2' }
		});
	});

	it('cancels the Ruffle wait when the animated portrait becomes static', async () => {
		vi.useFakeTimers();
		const wrapper = mount(NpcPortrait, { props: { gfx: 'portrait-a', image: false } });
		await flushPromises();
		expect(vi.getTimerCount()).toBe(1);

		await wrapper.setProps({ image: true });
		expect(wrapper.find('img').exists()).toBe(true);
		expect(vi.getTimerCount()).toBe(0);

		const ruffle = installRuffle();
		await vi.advanceTimersByTimeAsync(5_000);
		expect(ruffle.createPlayer).not.toHaveBeenCalled();
	});

	it('clears the pending Ruffle timer when the animated component unmounts', async () => {
		vi.useFakeTimers();
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'joveboze' } });
		await flushPromises();
		expect(vi.getTimerCount()).toBe(1);
		wrapper.unmount();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not create duplicate players when properties change repeatedly', async () => {
		const ruffle = installRuffle();
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'first', flashvars: 'frame=a' } });
		await flushPromises();
		await wrapper.setProps({ NPC: 'second', flashvars: 'frame=b' });
		await flushPromises();
		expect(ruffle.createPlayer).toHaveBeenCalledTimes(2);
		expect(wrapper.get('.swf').element.childElementCount).toBe(1);
	});

	it('ignores completion and failure from a previous SWF load', async () => {
		let rejectFirstLoad: ((reason: Error) => void) | undefined;
		const loadCalls: unknown[] = [];
		const createPlayer = vi.fn(() => {
			const element = document.createElement('div');
			const index = loadCalls.length;
			const load = vi.fn((options: unknown) => {
				loadCalls.push(options);
				return index === 0
					? new Promise((_resolve, reject) => {
							rejectFirstLoad = reject;
						})
					: Promise.resolve();
			});
			return Object.assign(element, { load });
		});
		(window as RuffleWindow).RufflePlayer = { newest: () => ({ createPlayer }) };
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'old-npc' } });
		await flushPromises();
		await wrapper.setProps({ NPC: 'new-npc' });
		await flushPromises();
		rejectFirstLoad?.(new Error('late failure from old SWF'));
		await flushPromises();
		expect(wrapper.emitted('error')).toBeUndefined();
		expect(wrapper.get('.swf').element.childElementCount).toBe(1);
	});

	it('removes a player whose load completes after a newer player has started', async () => {
		let resolveFirstLoad: (() => void) | undefined;
		const loadCalls: unknown[] = [];
		const players: HTMLDivElement[] = [];
		const createPlayer = vi.fn(() => {
			const element = document.createElement('div');
			players.push(element);
			const index = loadCalls.length;
			const load = vi.fn((options: unknown) => {
				loadCalls.push(options);
				return index === 0
					? new Promise<void>(resolve => {
							resolveFirstLoad = resolve;
						})
					: Promise.resolve();
			});
			return Object.assign(element, { load });
		});
		(window as RuffleWindow).RufflePlayer = { newest: () => ({ createPlayer }) };
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'old-npc' } });
		await flushPromises();
		await wrapper.setProps({ NPC: 'new-npc' });
		await flushPromises();
		resolveFirstLoad?.();
		await flushPromises();

		expect(players[0].parentElement).toBeNull();
		expect(players[1].parentElement).toBe(wrapper.get('.swf').element);
		expect(wrapper.get('.swf').element.childElementCount).toBe(1);
	});

	it('emits load-failed when the SWF cannot be loaded', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		installRuffle(() => Promise.reject(new Error('404')));
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'missing', flashvars: 'frame=speak' } });
		await flushPromises();
		expect(wrapper.emitted('error')).toEqual([['load-failed']]);
	});

	it('does not emit when the SWF loads', async () => {
		installRuffle();
		const wrapper = mount(AnimatedNPC, { props: { NPC: 'joveboze', flashvars: 'frame=speak' } });
		await flushPromises();
		expect(wrapper.emitted('error')).toBeUndefined();
	});
});

describe('DialogPage portrait wiring', () => {
	it('selects the portrait through NpcPortrait with the image flag', () => {
		const source = readFileSync(resolve(process.cwd(), 'src', 'pages', 'DialogPage.vue'), 'utf8');
		expect(source).toMatch(
			/<MonislPeaceScene\s+v-if="dialogState\?\.peaceScene"[^>]*\/>\s*<div v-else class="box">[\s\S]*?<NpcPortrait\s+:gfx="swfName"\s+:image="npcImage"\s+:flashvars="npcFlashvars"\s*\/>/
		);
		expect(source).not.toContain('<AnimatedNPC');
		expect(source).toContain('const npcImage = computed(() => dialogState.value?.pnj.image === true);');
	});
});
