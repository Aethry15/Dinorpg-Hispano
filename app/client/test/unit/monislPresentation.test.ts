import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import CapturedMonsters from '../../src/components/dinoz/CapturedMonsters.vue';
import DE from '../../src/i18n/locales/DE.json';
import EN from '../../src/i18n/locales/EN.json';
import ES from '../../src/i18n/locales/ES.json';
import FR from '../../src/i18n/locales/FR.json';

const sprites = vi.hoisted(() => ({ render: vi.fn(), destroy: vi.fn() }));

vi.mock('@eternaltwin/dinorpg_animations', () => ({
	smonster: class {
		constructor({ type }: { type: string }) {
			sprites.render(type);
			this.source = `data:image/png;base64,${type}`;
		}

		private readonly source: string;

		toRawImage(callback: (value: string) => void) {
			queueMicrotask(() => callback(this.source));
		}

		destroy() {
			sprites.destroy();
		}
	}
}));

function makeI18n(locale: string) {
	return createI18n({ locale, messages: { de: DE, en: EN, es: ES, fr: FR } });
}

describe('Monster Island presentation', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('shows the exact graphical variant, stored HP and all captures regardless of the companion cap', async () => {
		const wrapper = mount(CapturedMonsters, {
			props: {
				monsters: [
					{ id: 1, monsterId: Monster.GOUPIGNON, hp: 8 },
					{ id: 2, monsterId: Monster.GOUPIGNON2, hp: 10 },
					{ id: 3, monsterId: Monster.GOUPIGNON3, hp: 17 },
					{ id: 4, monsterId: Monster.GOUPIGNON, hp: 2 }
				]
			},
			global: { plugins: [makeI18n('es')] }
		});
		await vi.dynamicImportSettled();
		await flushPromises();
		const rows = wrapper.findAll('li');
		expect(rows.map(row => row.get('.name').text())).toEqual(Array(4).fill('Gupión'));
		expect(rows.map(row => row.get('img').attributes('src'))).toEqual(
			['goupi', 'goupi2', 'goupi3', 'goupi'].map(type => `data:image/png;base64,${type}`)
		);
		expect(rows[2]?.text()).toContain('17');
		expect(rows[3]?.text()).toContain('2');
		expect(sprites.render.mock.calls).toEqual([['goupi'], ['goupi2'], ['goupi3']]);
		expect(sprites.destroy).toHaveBeenCalledTimes(3);
	});

	it('does not infer a species or portrait from a legacy value that is not an exact species ID', async () => {
		const wrapper = mount(CapturedMonsters, {
			props: { monsters: [{ id: 1, monsterId: 'goupignon', hp: 12 }] },
			global: { plugins: [makeI18n('es')] }
		});
		await vi.dynamicImportSettled();
		await flushPromises();
		expect(wrapper.get('.name').text()).toBe('Monstruo');
		expect(wrapper.text()).toContain('12');
		expect(wrapper.find('img').exists()).toBe(false);
		expect(sprites.render).not.toHaveBeenCalled();
	});

	it('uses the original label and frame for a species with no explicit display or fight translation', async () => {
		const wrapper = mount(CapturedMonsters, {
			props: {
				monsters: [
					{ id: 1, monsterId: Monster.PINK_GROMSTER, hp: 12 },
					{ id: 2, monsterId: Monster.MINIMOUK, hp: 6 }
				]
			},
			global: { plugins: [makeI18n('de')] }
		});
		await vi.dynamicImportSettled();
		await flushPromises();
		const rows = wrapper.findAll('li');
		expect(rows[0]?.get('.name').text()).toBe('Rosa Gromster');
		expect(rows[0]?.get('img').attributes('src')).toBe('data:image/png;base64,grom2');
		expect(rows[1]?.get('.name').text()).toBe('Minimouk');
		expect(rows[1]?.get('img.half-size').attributes('src')).toBe('data:image/png;base64,mosqui');
	});

	it.each([
		['es', '1 semilla de', '3 semillas de', '9 semillas de'],
		['fr', '1 graine de', '3 graines de', '9 graines de'],
		['en', '1 Devourer seed!', '3 Devourer seeds!', '9 Devourer seeds!'],
		['de', '1 Samen der', '3 Samen der', '9 Samen der']
	])('localizes territorial seed production quantities in %s', (locale, ...expected) => {
		const i18n = makeI18n(locale);
		const quantities = [1, 3, 9];
		for (const [index, amount] of quantities.entries()) {
			const label = i18n.global.t('notifications.devourerSeedsGathered', { amount }, amount);
			expect(label).toContain(expected[index]);
			expect(label).not.toMatch(/\(s\)|\||\{amount\}/);
		}
	});
});
