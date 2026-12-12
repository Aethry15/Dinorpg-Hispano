import type { MtDungeonScene } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import MtOriginalDungeonCanvas from '../../../src/components/dungeon/MtOriginalDungeonCanvas.vue';

vi.mock('../../../src/components/dungeon/mtDungeonActorFrames.js', () => ({ loadMtDungeonActorFrames: vi.fn() }));
vi.mock('../../../src/components/dungeon/mtDungeonGuardianFrames.js', () => ({ loadMtDungeonGuardianFrames: vi.fn() }));

const pixi = vi.hoisted(() => ({ init: vi.fn(), load: vi.fn() }));

vi.mock('pixi.js', () => {
	class Container {
		children: Container[] = [];
		position = { x: 0, y: 0, set: vi.fn() };
		addChild(...items: Container[]) {
			this.children.push(...items);
		}
		removeChildren() {
			return this.children.splice(0);
		}
		destroy() {}
	}
	class Sprite extends Container {}
	class Application {
		canvas = document.createElement('canvas');
		renderer = { background: { color: 0 }, resolution: 1, resize: vi.fn() };
		stage = new Container();
		ticker = { add: vi.fn() };
		init() {
			return pixi.init();
		}
		destroy() {
			this.canvas.remove();
		}
	}
	return {
		AnimatedSprite: Sprite,
		Application,
		Assets: { load: pixi.load },
		BlurFilter: class {},
		Container,
		Graphics: class extends Container {},
		Sprite,
		Texture: { from: vi.fn() }
	};
});

function scene(): MtDungeonScene {
	return {
		level: 0,
		viewport: {
			ix: 0,
			iy: 0,
			minX: -2,
			minY: -1,
			maxXExclusive: 10,
			maxYExclusive: 11,
			overscanPixels: 480,
			visiblePixels: 360
		},
		mapWidth: 100,
		mapHeight: 100,
		skinKey: 'sewer2',
		fogMask: 0,
		fogColor: 0,
		floor: [
			{ x: 1, y: 1, ground: 'sewer', frameSeed: 1772, randomDrawIndex: 0, noiseId: 0 },
			{ x: 2, y: 1, ground: 'unexported-fixture', frameSeed: 1773, randomDrawIndex: 0, noiseId: 0 }
		],
		overlays: [],
		walls: [],
		features: [],
		fog: [],
		roomIds: []
	};
}

let wrapper: VueWrapper | undefined;
function open(development: boolean) {
	vi.stubEnv('DEV', development);
	wrapper = mount(MtOriginalDungeonCanvas, {
		props: { scene: scene() },
		global: { mocks: { $t: (key: string) => key } }
	});
	return wrapper;
}

beforeEach(() => {
	pixi.init.mockReset().mockResolvedValue(undefined);
	pixi.load.mockReset().mockResolvedValue({ source: {}, width: 40, height: 40 });
});
afterEach(() => {
	wrapper?.unmount();
	wrapper = undefined;
	vi.unstubAllEnvs();
});

it('shows the development calibration tools and limitations without treating an archive limitation as a failed load', async () => {
	const view = open(true);
	await vi.waitFor(() => expect(view.get('details').text()).toContain('unexported-fixture'));
	await view.get('input[type=checkbox]').setValue(true);
	await view.get('button[aria-label="Décaler à droite"]').trigger('click');
	expect(view.get('.mt-dungeon-renderer__calibration').text()).toContain('+1 px');
	expect(view.find('[role=alert]').exists()).toBe(false);
});

it('renders the canvas without development controls, archive details, or a false error in production', async () => {
	const view = open(false);
	await flushPromises();
	expect(view.find('canvas').exists()).toBe(true);
	expect(view.find('input[type=checkbox]').exists()).toBe(false);
	expect(view.find('details').exists()).toBe(false);
	expect(view.text()).not.toContain('unexported-fixture');
	expect(view.find('[role=alert]').exists()).toBe(false);
});

it('shows a safe error for a failed texture and retries loading it on the same canvas', async () => {
	pixi.load.mockRejectedValueOnce(new Error('private-path-with-seed'));
	const view = open(false);
	await flushPromises();
	const canvas = view.get('canvas').element;
	expect(view.get('[role=alert]').text()).toContain('dungeon.viewLoadFailed');
	expect(view.text()).not.toContain('private-path-with-seed');
	await view.get('[role=alert] button').trigger('click');
	await flushPromises();
	expect(view.get('canvas').element).toBe(canvas);
	expect(view.find('[role=alert]').exists()).toBe(false);
	expect(pixi.load).toHaveBeenCalledTimes(2);
	expect(pixi.init).toHaveBeenCalledTimes(1);
});

it('recovers from renderer initialization failure without exposing the exception', async () => {
	pixi.init.mockRejectedValueOnce(new Error('private Pixi initialization detail'));
	const view = open(false);
	await flushPromises();
	expect(view.find('canvas').exists()).toBe(false);
	expect(view.text()).not.toContain('private Pixi');
	await view.get('[role=alert] button').trigger('click');
	await flushPromises();
	expect(view.find('canvas').exists()).toBe(true);
	expect(view.find('[role=alert]').exists()).toBe(false);
	expect(pixi.init).toHaveBeenCalledTimes(2);
});

it('clears a real rendering error when a valid view is received', async () => {
	const view = open(false);
	await view.setProps({ frameFor: () => 0 });
	await flushPromises();
	expect(view.get('[role=alert]').text()).toContain('dungeon.viewLoadFailed');
	expect(view.text()).not.toContain('Invalid sprite frame');
	await view.setProps({ frameFor: undefined });
	await flushPromises();
	expect(view.find('[role=alert]').exists()).toBe(false);
});
