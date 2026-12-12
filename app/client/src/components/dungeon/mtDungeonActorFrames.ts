/**
 * Legacy sdino uses an older PixiJS scene graph than Remastered's PixiJS 8.
 * This module asks the existing raw image APIs to rasterize the original
 * frames, then loads only their image URLs into
 * PixiJS 8 textures. NO legacy Container/Sprite is shared between renderers.
 */
import { Assets, type Texture } from 'pixi.js';

import { loadAnimations } from '../../utils/animations';

interface LegacyDinozAnimation {
	toRawImage(callback: (source: string) => void, width: number, height: number): void;
	toRawAnimation(callback: (sources: string[]) => void, width: number, height: number): void;
	destroy(options: { children: boolean }): void;
}

const cache = new Map<string, Promise<readonly Texture[]>>();

async function renderFrameSources(code: string, animated: boolean): Promise<readonly string[]> {
	const { sdino } = await loadAnimations();
	return new Promise((resolve, reject) => {
		let legacy: LegacyDinozAnimation | undefined;
		try {
			legacy = new sdino({
				data: code,
				flip: true,
				pflag: false,
				autoUpdate: false
			}) as unknown as LegacyDinozAnimation;
			const receive = (sources: readonly string[]) => {
				legacy?.destroy({ children: true });
				if (sources.length && sources.every(source => source.startsWith('data:image/'))) resolve(sources);
				else reject(new Error('Aucune frame image produite par sdino'));
			};
			if (animated) legacy.toRawAnimation(receive, 70, 70);
			else legacy.toRawImage(source => receive([source]), 70, 70);
		} catch (error) {
			legacy?.destroy({ children: true });
			reject(error);
		}
	});
}

export function loadMtDungeonActorFrames(code: string, animated: boolean): Promise<readonly Texture[]> {
	if (!code) return Promise.reject(new Error('Code graphique du Dinoz manquant'));
	const key = `${animated ? 'walk' : 'stand'}:${code}`;
	const existing = cache.get(key);
	if (existing) return existing;
	const pending = renderFrameSources(code, animated).then(sources =>
		Promise.all(sources.map(source => Assets.load<Texture>(source)))
	);
	cache.set(key, pending);
	void pending.catch(() => {
		if (cache.get(key) === pending) cache.delete(key);
	});
	return pending;
}
