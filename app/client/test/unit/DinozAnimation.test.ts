import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import DinozAnimation from '../../src/components/dinoz/DinozAnimation.vue';

const legacy = vi.hoisted(() => ({
	receive: [] as ((source: string) => void)[],
	create: vi.fn(),
	destroy: vi.fn()
}));
vi.mock('@eternaltwin/dinorpg_animations', () => ({
	dino: class {
		constructor(options: unknown) {
			legacy.create(options);
		}
		toRawImage(callback: (source: string) => void) {
			legacy.receive.push(callback);
		}
		destroy = legacy.destroy;
	}
}));

const firstFrame = 'data:image/png;base64,QQ==';
const secondFrame = 'data:image/png;base64,Qg==';

// The animation package is imported on demand, so a model only exists once that import settles.
async function settle() {
	await vi.dynamicImportSettled();
	await flushPromises();
}

describe('Dinoz portrait rasterization', () => {
	it('keeps the raster through irrelevant PV updates and replaces it when the damage band changes', async () => {
		legacy.receive.length = 0;
		const wrapper = mount(DinozAnimation, { props: { display: 'dinoz', life: 0.9 } });
		await settle();
		legacy.receive[0]!(firstFrame);
		await nextTick();
		expect(wrapper.get('img').attributes('src')).toBe(firstFrame);
		expect(legacy.create).toHaveBeenCalledWith(expect.objectContaining({ autoUpdate: false, damages: 0 }));
		await wrapper.setProps({ life: 0.8 });
		await settle();
		expect(legacy.receive).toHaveLength(1);
		await wrapper.setProps({ life: 0.4 });
		await settle();
		expect(legacy.receive).toHaveLength(2);
		expect(wrapper.get('img').attributes('src')).toBe(firstFrame);
		legacy.receive[1]!(secondFrame);
		await nextTick();
		expect(wrapper.get('img').attributes('src')).toBe(secondFrame);
		expect(legacy.destroy).toHaveBeenCalledTimes(2);
		wrapper.unmount();
	});

	it('ignores stale callbacks after a new appearance or unmount and omits invalid image sources', async () => {
		legacy.receive.length = 0;
		const wrapper = mount(DinozAnimation, { props: { display: 'old-code', life: 1 } });
		await settle();
		await wrapper.setProps({ display: 'new-code' });
		await settle();
		legacy.receive[0]!(firstFrame);
		legacy.receive[1]!('');
		await nextTick();
		expect(wrapper.find('img').exists()).toBe(false);
		await wrapper.setProps({ isFrozen: true });
		await settle();
		wrapper.unmount();
		legacy.receive[2]!(secondFrame);
		expect(legacy.destroy).toHaveBeenCalledTimes(3);
	});
});
