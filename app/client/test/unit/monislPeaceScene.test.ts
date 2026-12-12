import { peaceInterventions } from '@dinorpg/core/models/dialogs/data/monislPeace.dialog.js';
import { DinoAction, EntranceEffect, type preFightLoader } from '@dinorpg/core/models/fight/transpiler.js';
import { mount } from '@vue/test-utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import MonislPeaceScene from '../../src/components/fight/MonislPeaceScene.vue';
import de from '../../src/i18n/locales/DE.json';
import en from '../../src/i18n/locales/EN.json';
import es from '../../src/i18n/locales/ES.json';
import fr from '../../src/i18n/locales/FR.json';

const { createRenderer, destroy } = vi.hoisted(() => ({ createRenderer: vi.fn(), destroy: vi.fn() }));

vi.mock('@eternaltwin/dinorpg_animations', () => ({
	Fight: class {
		constructor(config: preFightLoader) {
			createRenderer(config);
		}
		getDisplay() {
			return document.createElement('canvas');
		}
		destroy() {
			destroy();
		}
	}
}));

vi.mock('vue-i18n', () => ({
	useI18n: () => ({ locale: { value: 'es' }, t: (key: string) => key })
}));

beforeEach(() => vi.resetAllMocks());

const firstLine = { phaseId: 'end_antrax1', speaker: 'antraxov', text: 'Grotox...' } as const;

it('stages the eight historical models on the two sides of the ruins, with no combat actions', () => {
	const scene = mount(MonislPeaceScene, { props: firstLine });
	const config = createRenderer.mock.calls[0]?.[0] as Required<preFightLoader> & { settings: boolean };
	expect(config).toMatchObject({ bg: 'm_cuzcous', lang: 'es', settings: false });
	expect(config.history.map(step => step.action)).toEqual([DinoAction.DISPLAY, ...Array(8).fill(DinoAction.ADD)]);
	const actors = config.history.flatMap(step => (step.action === DinoAction.ADD ? [step.fighter] : []));
	expect(actors.map(actor => [actor.gfx, actor.side])).toEqual([
		['frking', true],
		['frutox', true],
		['frutox', true],
		['frutox', true],
		['muking', false],
		['mugard', false],
		['mugard', false],
		['mugard', false]
	]);
	expect(new Set(actors.map(actor => actor.fid)).size).toBe(8);
	expect(new Set(actors.map(actor => `${actor.x},${actor.y}`)).size).toBe(8);
	expect(actors.every(actor => !actor.dino && actor.entrance === EntranceEffect.STAND)).toBe(true);
	expect(scene.get('canvas').attributes('aria-hidden')).toBe('true');
	scene.unmount();
	expect(destroy).toHaveBeenCalledOnce();
});

it('updates one accessible caption for every intervention in each locale without resetting the stage', async () => {
	const scene = mount(MonislPeaceScene, { props: firstLine });
	const speakers = [
		'antraxov',
		'grotox',
		'antraxov',
		'grotox',
		'antraxov',
		'grotox',
		'grotox',
		'antraxov',
		'grotox',
		'antraxov',
		'hindy'
	] as const;
	const canvas = scene.get('canvas').element;
	for (const locale of [es, fr, en, de]) {
		for (const [index, phaseId] of peaceInterventions.entries()) {
			const speaker = speakers[index]!;
			const text = locale.npc.monislPeace.monisl_peace_meeting[phaseId];
			await scene.setProps({ phaseId, speaker, text });
			expect(scene.findAll('[data-peace-bubble]')).toHaveLength(1);
			const bubble = scene.get<HTMLParagraphElement>('[data-peace-bubble]');
			expect(bubble.attributes()).toMatchObject({
				'data-phase': phaseId,
				'data-speaker': speaker,
				'aria-live': 'polite'
			});
			expect(bubble.get('[data-peace-text]').text()).toBe(text.trim());
			expect(bubble.find('.peace-caption-tail').exists()).toBe(speaker !== 'hindy');
			const horizontalAnchor = Number.parseFloat(bubble.element.style.getPropertyValue('--peace-x'));
			if (speaker === 'grotox') expect(horizontalAnchor).toBeCloseTo((188 / 488) * 100);
			if (speaker === 'antraxov') expect(horizontalAnchor).toBeCloseTo((300 / 488) * 100);
			if (speaker === 'hindy') expect(bubble.classes()).toContain('peace-caption--narration');
			expect(scene.get('canvas').element).toBe(canvas);
		}
	}
	expect(createRenderer).toHaveBeenCalledOnce();
	scene.unmount();
});

it('reports an unavailable renderer without mounting a fight canvas', async () => {
	createRenderer.mockImplementationOnce(() => {
		throw new Error('Renderer unavailable');
	});
	const scene = mount(MonislPeaceScene, { props: firstLine });
	await nextTick();
	expect(scene.find('canvas').exists()).toBe(false);
	expect(scene.get('[role=status]').text()).toBe('npc.monislPeace.sceneUnavailable');
	expect(scene.get('[data-peace-text]').text()).toBe(firstLine.text);
	expect(scene.find('.peace-caption-tail').exists()).toBe(false);
	scene.unmount();
});
