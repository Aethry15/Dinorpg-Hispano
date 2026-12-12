/**
 * Colours of the Dinoz of Clan Championship ranks S, SS and SSS: three variants each, palettes 10 to 18
 * of their look (A to I, see `CLAN_EGG_PALETTES`). No race has palettes that far, so they are made here
 * from the race's own first palette, turned into tones its races never wear:
 *  - S   every colour turned round the colour wheel: the opposite hue, a third, two thirds;
 *  - SS  dark: deep violet, abyssal crimson, midnight blue;
 *  - SSS two tones, light parts against dark ones: gold and black-violet, platinum and night blue,
 *        embers and black-red.
 * The animation package picks a Dinoz's palette in `initPalette`; it is extended once, when the package
 * loads, without changing the package itself.
 */
type Palette = string[][];

function toHsl(hex: string): [number, number, number] {
	const value = parseInt(hex.replace('#', ''), 16);
	const r = ((value >> 16) & 255) / 255;
	const g = ((value >> 8) & 255) / 255;
	const b = (value & 255) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) / 6 : max === g ? ((b - r) / d + 2) / 6 : ((r - g) / d + 4) / 6;
	return [h * 360, s, l];
}

function toHex(h: number, s: number, l: number): string {
	const hue = (((h % 360) + 360) % 360) / 360;
	const sat = Math.min(1, Math.max(0, s));
	const lig = Math.min(1, Math.max(0, l));
	const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
	const p = 2 * lig - q;
	const channel = (t: number) => {
		const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
		const c = x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
		return Math.round(c * 255)
			.toString(16)
			.padStart(2, '0');
	};
	return `#${channel(hue + 1 / 3)}${channel(hue)}${channel(hue - 1 / 3)}`.toUpperCase();
}

type Transform = (h: number, s: number, l: number) => [number, number, number];

const turn =
	(degrees: number): Transform =>
	(h, s, l) => [h + degrees, Math.max(s, 0.4), l];
const dark =
	(hue: number): Transform =>
	(_h, s, l) => [hue, Math.min(1, s * 0.6 + 0.35), l * 0.62];
const twoTones =
	(light: [number, number, number], shadow: [number, number, number]): Transform =>
	(_h, _s, l) =>
		l > 0.6 ? [light[0], light[1], l * light[2]] : [shadow[0], shadow[1], l * shadow[2]];

const TRANSFORMS: Record<number, Transform> = {
	// S (A, B, C): the opposite hue, a third and two thirds round.
	10: turn(180),
	11: turn(120),
	12: turn(240),
	// SS (D, E, F): deep violet, abyssal crimson, midnight blue.
	13: dark(275),
	14: dark(350),
	15: dark(215),
	// SSS (G, H, I): gold and black-violet, platinum and night blue, embers and black-red.
	16: twoTones([44, 0.92, 0.9], [285, 0.5, 0.5]),
	17: twoTones([210, 0.18, 1.08], [228, 0.5, 0.45]),
	18: twoTones([18, 0.95, 0.85], [355, 0.65, 0.42])
};

/** The palette of a Dinoz of rank S, SS or SSS (index 10 to 18), from its race's first palette. */
export function clanEggPalette(base: Palette, index: number): Palette {
	const transform = TRANSFORMS[index];
	if (!transform) return base;
	return base.map(group => group.map(color => toHex(...transform(...toHsl(color)))));
}

/** Whether a palette index belongs to the ranks S, SS and SSS. */
export function isClanEggPaletteIndex(index: unknown): index is number {
	return typeof index === 'number' && index in TRANSFORMS;
}

type PaletteOwner = {
	_description: number[];
	_dinoInfos?: { palette?: Palette[] };
	_palette?: Palette;
	initPalette(): void;
};

const cache = new WeakMap<Palette, Map<number, Palette>>();
let installed = false;

/** Teaches the animation package the palettes 10 to 18 (once). */
export function installClanEggPalettes(animations: { sdino: { prototype: object } }): void {
	if (installed) return;
	// `sdino` and `dino` share the same parent class, which picks the palette. A package without it
	// (a stand-in in tests) is left as it is.
	let base: PaletteOwner | undefined;
	try {
		base = Object.getPrototypeOf(animations.sdino?.prototype ?? {}) as PaletteOwner | undefined;
	} catch {
		return;
	}
	if (!base || typeof base.initPalette !== 'function') return;
	const pick = base.initPalette;
	base.initPalette = function (this: PaletteOwner) {
		const index = this._description?.[14];
		const first = this._dinoInfos?.palette?.[0];
		if (first && isClanEggPaletteIndex(index)) {
			const byIndex = cache.get(first) ?? new Map<number, Palette>();
			cache.set(first, byIndex);
			if (!byIndex.has(index)) byIndex.set(index, clanEggPalette(first, index));
			this._palette = byIndex.get(index);
			return;
		}
		pick.call(this);
	};
	installed = true;
}
