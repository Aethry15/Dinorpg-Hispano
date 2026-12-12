import { NPC_PORTRAIT_VERSIONS } from '../constants/npcPortraitVersions.js';

/** Folder of static NPC portraits inside `publicDir`. */
export const NPC_PORTRAIT_DIR = 'img/pnj';

/** Safe resource identifier: letters, digits, `_` and `-` only (no dots, slashes or encoded characters). */
const SAFE_GFX = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_VERSION = /^[A-Za-z0-9._-]{1,32}$/;

export type NpcPortraitMode = 'static' | 'animated' | 'none';

export interface NpcPortraitSource {
	gfx?: string | null;
	image?: boolean | null;
}

export function isSafeNpcGfx(gfx: unknown): gfx is string {
	return typeof gfx === 'string' && SAFE_GFX.test(gfx);
}

/**
 * - `image === true`: static portrait, only with a safe `gfx` (an invalid value never falls back to a SWF).
 * - otherwise: the existing animated portrait whenever `gfx` is present (unchanged behaviour).
 */
export function resolveNpcPortraitMode(source: NpcPortraitSource | null | undefined): NpcPortraitMode {
	if (!source) return 'none';
	if (source.image === true) {
		return isSafeNpcGfx(source.gfx) ? 'static' : 'none';
	}
	return source.gfx ? 'animated' : 'none';
}

function currentBaseUrl(): string {
	return import.meta.env?.BASE_URL ?? '/';
}

/** Builds `{BASE_URL}img/pnj/{gfx}.webp[?v=version]`, or `null` for an unsafe identifier. */
export function buildNpcPortraitUrl(
	gfx: unknown,
	baseUrl: string = currentBaseUrl(),
	versions: Readonly<Record<string, string>> = NPC_PORTRAIT_VERSIONS
): string | null {
	if (!isSafeNpcGfx(gfx)) return null;
	const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
	const version = Object.prototype.hasOwnProperty.call(versions, gfx) ? versions[gfx] : undefined;
	const query = version && SAFE_VERSION.test(version) ? `?v=${version}` : '';
	return `${base}${NPC_PORTRAIT_DIR}/${gfx}.webp${query}`;
}
