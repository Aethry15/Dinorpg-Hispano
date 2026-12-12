/**
 * Original MT smonster stand frames rasterized by the legacy animation package,
 * then cropped consistently before being loaded into PixiJS 8.
 *
 * Uncalibrated graphics share a single alpha crop across all frames. Calibrated
 * graphics use the Flash registration point of the untrimmed export.
 */
import { Assets, type Texture } from 'pixi.js';

import { loadAnimations } from '../../utils/animations';

interface LegacyMonster {
	collider: { width: number; height: number };
	scale: { set(value: number): void };
	playing: boolean;
	toRawAnimation(callback: (frames: string[]) => void, width: number, height: number): void;
	destroy(options?: { children: boolean }): void;
}

const FRAME_SIZE = 160;
const PADDING = 2;
const ALPHA_THRESHOLD = 8;
const cache = new Map<string, Promise<readonly Texture[]>>();

// Motion Twin miniMonstres.fla, _p0 frames 242 and 258. Each box is gabari
// transformed into that monster's own registration coordinates.
const FLASH_BOXES = {
	mosqui: { left: -23.822433, right: 19.217557, top: -39.008752, bottom: 4.435072 },
	singmu: { left: -19.034662, right: 14.353912, top: -30.365979, bottom: 7.917909 }
};
type RegisteredGraphic = keyof typeof FLASH_BOXES;
const TILE_SIZE = 40;
// For these two exports 1.0.10 shifts the artwork and the shadow up by 7.7 units.
const FLASH_ORIGIN_Y = FRAME_SIZE / 2 - 7.7;

export function mtRegisteredGuardianGraphic(gfx: string, mapId?: string): RegisteredGraphic | undefined {
	if (gfx === 'mosqui') return gfx;
	if (gfx === 'singmu' && mapId === 'mquetz_0') return gfx;
	// cuzbos references the singmu frame. View.hx fits the frame's box in
	// exploration; the 500% size in monsters.xml belongs to combat.
	if (gfx === 'cuzbos' && mapId === 'mcuzco_2') return 'singmu';
	return undefined;
}

export function mtRegisteredGuardianPlacement(
	gfx: RegisteredGraphic,
	guardian: { x: number; y: number },
	viewport: { ix: number; iy: number },
	leaderX: number | undefined,
	facingRight: boolean
) {
	const { left, right, top, bottom } = FLASH_BOXES[gfx];
	// View.hx weights the upper Y bound by 0.8 when fitting the box.
	const scale = Math.min(1, TILE_SIZE / 2 / Math.max(-left, right, -top * 0.8, bottom));
	const flipped = guardian.x === leaderX ? !facingRight : leaderX !== undefined && guardian.x < leaderX;
	return {
		x: (guardian.x - viewport.ix + 0.5) * TILE_SIZE,
		y: (guardian.y - viewport.iy + 0.6) * TILE_SIZE,
		anchorX: 0.5,
		anchorY: FLASH_ORIGIN_Y / FRAME_SIZE,
		scaleX: flipped ? -scale : scale,
		scaleY: scale,
		// miniMonstres.fla plays the nested stand timeline at 40 fps.
		animationSpeed: 40 / 60
	};
}

async function rawStandFrames(gfx: string, registered: boolean): Promise<readonly string[]> {
	const { smonster } = await loadAnimations();
	return new Promise((resolve, reject) => {
		let monster: LegacyMonster | undefined;
		try {
			monster = new smonster({ type: gfx, pflag: false, autoUpdate: false }) as unknown as LegacyMonster;
			const width = Math.max(1, monster.collider.width);
			const height = Math.max(1, monster.collider.height);
			monster.scale.set(registered ? 1 : Math.min(1, 52 / width, 52 / height));
			monster.toRawAnimation(
				frames => {
					try {
						if (!frames.length || frames.some(src => !src.startsWith('data:image/')))
							throw new Error(`Frames smonster invalides pour ${gfx}`);
						resolve(frames);
					} catch (error) {
						reject(error);
					} finally {
						monster?.destroy({ children: true });
					}
				},
				FRAME_SIZE,
				FRAME_SIZE
			);
		} catch (error) {
			monster?.destroy({ children: true });
			reject(error);
		}
	});
}

function decodeFrame(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error('Décodage de frame MT impossible'));
		image.src = src;
	});
}

/** Crop using the union of every animated frame, never one rectangle per frame. */
async function cropStandFrames(sources: readonly string[]): Promise<readonly string[]> {
	// jsdom ne décode pas réellement les images data: utilisées par les tests.
	// On conserve les frames originales dans cet environnement.
	if (
		typeof document === 'undefined' ||
		typeof Image === 'undefined' ||
		navigator.userAgent.toLowerCase().includes('jsdom')
	) {
		return sources;
	}
	const images = await Promise.all(sources.map(decodeFrame));
	const width = images[0]!.naturalWidth;
	const height = images[0]!.naturalHeight;
	if (!width || !height || images.some(img => img.naturalWidth !== width || img.naturalHeight !== height))
		return sources;

	const sourceCanvas = document.createElement('canvas');
	sourceCanvas.width = width;
	sourceCanvas.height = height;
	const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
	if (!sourceCtx) return sources;

	let left = width;
	let top = height;
	let right = -1;
	let bottom = -1;
	for (const img of images) {
		sourceCtx.clearRect(0, 0, width, height);
		sourceCtx.drawImage(img, 0, 0);
		const pixels = sourceCtx.getImageData(0, 0, width, height).data;
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				if (pixels[(y * width + x) * 4 + 3]! <= ALPHA_THRESHOLD) continue;
				left = Math.min(left, x);
				top = Math.min(top, y);
				right = Math.max(right, x);
				bottom = Math.max(bottom, y);
			}
		}
	}
	if (right < left || bottom < top) return sources;
	left = Math.max(0, left - PADDING);
	top = Math.max(0, top - PADDING);
	right = Math.min(width - 1, right + PADDING);
	bottom = Math.min(height - 1, bottom + PADDING);
	const cropWidth = right - left + 1;
	const cropHeight = bottom - top + 1;
	if (cropWidth === width && cropHeight === height) return sources;

	const output = document.createElement('canvas');
	output.width = cropWidth;
	output.height = cropHeight;
	const outputCtx = output.getContext('2d');
	if (!outputCtx) return sources;

	return images.map(img => {
		outputCtx.clearRect(0, 0, cropWidth, cropHeight);
		outputCtx.drawImage(img, -left, -top);
		return output.toDataURL('image/png');
	});
}

export function loadMtDungeonGuardianFrames(gfx: string, mapId?: string): Promise<readonly Texture[]> {
	if (!/^[a-z][a-z0-9]*$/.test(gfx)) return Promise.reject(new Error('Identifiant graphique MT invalide'));
	const registered = mtRegisteredGuardianGraphic(gfx, mapId);
	const key = registered ? `${registered}:registered` : gfx;
	const prior = cache.get(key);
	if (prior) return prior;
	const pending = rawStandFrames(registered ?? gfx, registered !== undefined)
		.then(sources => (registered ? sources : cropStandFrames(sources)))
		.then(sources => Promise.all(sources.map(src => Assets.load<Texture>(src))));
	cache.set(key, pending);
	void pending.catch(() => {
		if (cache.get(key) === pending) cache.delete(key);
	});
	return pending;
}
