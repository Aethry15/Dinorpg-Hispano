import { describe, expect, it, vi } from 'vitest';

import {
	loadMtDungeonGuardianFrames,
	mtRegisteredGuardianGraphic,
	mtRegisteredGuardianPlacement
} from '../../../src/components/dungeon/mtDungeonGuardianFrames.js';

const mocks = vi.hoisted(() => ({
	loaded: [] as string[],
	constructors: [] as unknown[],
	stopped: 0
}));
vi.mock('@eternaltwin/dinorpg_animations', () => ({
	smonster: class {
		collider = { width: 30, height: 35 };
		scale = { set: vi.fn() };
		playing = false;
		constructor(data: unknown) {
			mocks.constructors.push(data);
		}
		toRawAnimation(cb: (frames: string[]) => void, width: number, height: number) {
			expect(width).toBe(160);
			expect(height).toBe(160);
			cb(['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB']);
		}
		destroy() {
			mocks.stopped++;
		}
	}
}));
vi.mock('pixi.js', () => ({
	Assets: {
		load: (url: string) => {
			mocks.loaded.push(url);
			return Promise.resolve({ url });
		}
	}
}));

describe('MT smonster legacy frame bridge', () => {
	it('converts authentic smonster frames to PixiJS 8-compatible textures', async () => {
		const first = await loadMtDungeonGuardianFrames('worm2');
		const second = await loadMtDungeonGuardianFrames('worm2');
		expect(first).toHaveLength(2);
		expect(first).toBe(second);
		expect(mocks.loaded).toHaveLength(2);
		expect(mocks.constructors).toEqual([{ type: 'worm2', pflag: false, autoUpdate: false }]);
		expect(mocks.stopped).toBe(1);
	});
	it('rejects invalid graphical IDs before constructing a legacy animator', async () => {
		await expect(loadMtDungeonGuardianFrames('../../evil')).rejects.toThrow('invalide');
	});
	it('loads the registered mosqui stand frames once', async () => {
		const frames = await loadMtDungeonGuardianFrames('mosqui');
		expect(frames).toHaveLength(2);
		expect(await loadMtDungeonGuardianFrames('mosqui')).toBe(frames);
		expect(mocks.constructors.at(-1)).toEqual({ type: 'mosqui', pflag: false, autoUpdate: false });
	});
});

describe('archived mosqui guardian placement', () => {
	it('positions the Flash registration point instead of the bottom of the visible texture', () => {
		const placement = mtRegisteredGuardianPlacement('mosqui', { x: 8, y: 9 }, { ix: 5, iy: 7 }, 7, true);
		expect(placement).toMatchObject({ x: 140, y: 104, anchorX: 0.5, animationSpeed: 40 / 60 });
		expect(placement.anchorY * 160).toBeCloseTo(72.3);
		expect(placement.scaleX).toBeCloseTo(0.640882);
		expect(placement.scaleY).toBe(placement.scaleX);
	});
	it('rebases to the camera without changing the artwork scale or registration', () => {
		const guardian = { x: 8, y: 9 };
		const before = mtRegisteredGuardianPlacement('mosqui', guardian, { ix: 5, iy: 7 }, 9, false);
		const after = mtRegisteredGuardianPlacement('mosqui', guardian, { ix: 6, iy: 5 }, 9, false);
		expect(after).toEqual({ ...before, x: before.x - 40, y: before.y + 80 });
		expect(after.scaleX).toBe(-after.scaleY);
	});
	it('faces opposite the leader when in the same column', () => {
		const guardian = { x: 8, y: 9 };
		const viewport = { ix: 5, iy: 7 };
		expect(mtRegisteredGuardianPlacement('mosqui', guardian, viewport, 8, false).scaleX).toBeLessThan(0);
		expect(mtRegisteredGuardianPlacement('mosqui', guardian, viewport, 8, true).scaleX).toBeGreaterThan(0);
	});
});

describe('archived Quetzaco Demyo placement', () => {
	it('uses the Demyo box and registers its original stand frames at the tile origin', () => {
		const placement = mtRegisteredGuardianPlacement('singmu', { x: 8, y: 9 }, { ix: 5, iy: 7 }, 9, false);
		expect(placement).toMatchObject({ x: 140, y: 104, anchorX: 0.5, animationSpeed: 40 / 60 });
		expect(placement.anchorY * 160).toBeCloseTo(72.3);
		expect(placement.scaleY).toBeCloseTo(0.82329, 5);
		expect(placement.scaleX).toBe(-placement.scaleY);
	});
	it('keeps calibration and cached frames scoped to Quetzaco', async () => {
		expect(mtRegisteredGuardianGraphic('singmu', 'mquetz_0')).toBe('singmu');
		expect(mtRegisteredGuardianGraphic('singmu', 'mcuzco_0')).toBeUndefined();
		expect(mtRegisteredGuardianGraphic('cuzbos', 'mquetz_0')).toBeUndefined();
		const temple = await loadMtDungeonGuardianFrames('singmu', 'mquetz_0');
		expect(await loadMtDungeonGuardianFrames('singmu', 'mquetz_0')).toBe(temple);
		expect(await loadMtDungeonGuardianFrames('singmu', 'mcuzco_0')).not.toBe(temple);
	});
	it('uses the same archived stand frames for the final Cuzcús boss, without scaling ordinary Demyos', async () => {
		expect(mtRegisteredGuardianGraphic('cuzbos', 'mcuzco_2')).toBe('singmu');
		expect(mtRegisteredGuardianGraphic('cuzbos', 'mcuzco_1')).toBeUndefined();
		expect(mtRegisteredGuardianGraphic('singmu', 'mcuzco_2')).toBeUndefined();
		const boss = await loadMtDungeonGuardianFrames('cuzbos', 'mcuzco_2');
		expect(boss).toBe(await loadMtDungeonGuardianFrames('singmu', 'mquetz_0'));
		expect(boss).not.toBe(await loadMtDungeonGuardianFrames('singmu', 'mcuzco_2'));
	});
});
