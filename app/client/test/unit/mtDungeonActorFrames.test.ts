import { describe, expect, it, vi } from 'vitest';

import { loadMtDungeonActorFrames } from '../../src/components/dungeon/mtDungeonActorFrames.js';

const legacy = vi.hoisted(() => ({
	frame: vi.fn((receive: (source: string) => void) => receive('data:image/png;base64,QQ==')),
	animation: vi.fn((receive: (sources: string[]) => void) =>
		receive(['data:image/png;base64,QQ==', 'data:image/png;base64,Qg=='])
	),
	destroy: vi.fn()
}));

vi.mock('@eternaltwin/dinorpg_animations', () => ({
	sdino: class {
		toRawImage = legacy.frame;
		toRawAnimation = legacy.animation;
		destroy = legacy.destroy;
	}
}));
vi.mock('pixi.js', () => ({
	Assets: { load: vi.fn(async (source: string) => ({ source })) }
}));

describe('MT dungeon actor texture isolation', () => {
	it('can render the standing Dinoz before extracting the walking animation', async () => {
		await expect(loadMtDungeonActorFrames('standing-dinoz', false)).resolves.toEqual([
			{ source: 'data:image/png;base64,QQ==' }
		]);
		expect(legacy.frame).toHaveBeenCalledTimes(1);
		expect(legacy.animation).not.toHaveBeenCalled();
		expect(legacy.destroy).toHaveBeenCalledWith({ children: true });
	});
	it('loads independently rasterized animation frames as native PixiJS textures', async () => {
		const frames = await loadMtDungeonActorFrames('walking-dinoz', true);
		expect(frames).toEqual([{ source: 'data:image/png;base64,QQ==' }, { source: 'data:image/png;base64,Qg==' }]);
	});
	it('deduplicates requests while keeping standing and walking cache entries separate', async () => {
		const still = loadMtDungeonActorFrames('another-dinoz', false);
		const walk = loadMtDungeonActorFrames('another-dinoz', true);
		expect(loadMtDungeonActorFrames('another-dinoz', false)).toBe(still);
		expect(loadMtDungeonActorFrames('another-dinoz', true)).toBe(walk);
		await expect(still).resolves.toHaveLength(1);
		await expect(walk).resolves.toHaveLength(2);
	});
	it('fails closed for missing actor graphics', async () => {
		await expect(loadMtDungeonActorFrames('', false)).rejects.toThrow('manquant');
	});
	it('evicts failed frames so a later request can succeed', async () => {
		legacy.frame.mockImplementationOnce(receive => receive(''));
		await expect(loadMtDungeonActorFrames('unavailable-once', false)).rejects.toThrow('sdino');
		await expect(loadMtDungeonActorFrames('unavailable-once', false)).resolves.toHaveLength(1);
	});
});
