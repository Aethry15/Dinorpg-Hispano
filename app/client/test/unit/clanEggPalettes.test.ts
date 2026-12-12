import { describe, expect, it } from 'vitest';

import { clanEggPalette, installClanEggPalettes, isClanEggPaletteIndex } from '../../src/utils/clanEggPalettes.js';

const base = [
	['#F0DC99', '#FFAA1E'],
	['#97CBFF', '#3A6E2C']
];

describe('palettes of the Dinoz of ranks S, SS and SSS', () => {
	it('belong to the indexes 10 to 18 only, three for each rank', () => {
		expect([0, 1, 3, 9, 10, 14, 18, 19].map(isClanEggPaletteIndex)).toEqual([
			false, false, false, false, true, true, true, false
		]);
	});

	it('turn every colour of the race into a tone the race never wears', () => {
		for (const index of [10, 11, 12, 13, 14, 15, 16, 17, 18]) {
			const palette = clanEggPalette(base, index);
			expect(palette.map(group => group.length)).toEqual([2, 2]);
			palette.flat().forEach((color, i) => {
				expect(color).toMatch(/^#[0-9A-F]{6}$/);
				expect(color).not.toBe(base.flat()[i].toUpperCase());
			});
		}
	});

	it('picks those palettes for the Dinoz that ask for them, and leaves the others to the package', () => {
		class Base {
			_description: number[] = [];
			_dinoInfos = { palette: [base, [['#000000']]] };
			_palette?: string[][];
			initPalette() {
				this._palette = this._dinoInfos.palette[1];
			}
		}
		class Sdino extends Base {}
		installClanEggPalettes({ sdino: Sdino });
		const ranked = new Sdino();
		ranked._description[14] = 16;
		ranked.initPalette();
		expect(ranked._palette).toEqual(clanEggPalette(base, 16));
		const rare = new Sdino();
		rare._description[14] = 1;
		rare.initPalette();
		expect(rare._palette).toEqual([['#000000']]);
	});
});
