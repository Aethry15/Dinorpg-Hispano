import { describe, expect, it } from 'vitest';

import { buildNpcPortraitUrl, isSafeNpcGfx, resolveNpcPortraitMode } from '../../src/utils/npcPortrait.js';

describe('NPC portrait mode', () => {
	it('keeps the animated portrait when image is absent or false', () => {
		expect(resolveNpcPortraitMode({ gfx: 'joveboze' })).toBe('animated');
		expect(resolveNpcPortraitMode({ gfx: 'joveboze', image: false })).toBe('animated');
		expect(resolveNpcPortraitMode({ gfx: 'joveboze', image: null })).toBe('animated');
	});

	it('uses the static portrait only when image is exactly true', () => {
		expect(resolveNpcPortraitMode({ gfx: 'frutguard', image: true })).toBe('static');
	});

	it('shows nothing without gfx', () => {
		expect(resolveNpcPortraitMode(null)).toBe('none');
		expect(resolveNpcPortraitMode(undefined)).toBe('none');
		expect(resolveNpcPortraitMode({ gfx: null })).toBe('none');
		expect(resolveNpcPortraitMode({ gfx: '', image: false })).toBe('none');
		expect(resolveNpcPortraitMode({ gfx: null, image: true })).toBe('none');
	});

	it('never falls back to an animated portrait for an invalid static gfx', () => {
		for (const gfx of ['../frutguard', 'a/b', 'a\\b', 'a.b', 'frutguard.webp', '%2e%2e', 'x y', '', ' frutguard']) {
			expect(resolveNpcPortraitMode({ gfx, image: true })).toBe('none');
		}
	});
});

describe('NPC portrait identifier', () => {
	it('accepts letters, digits, underscores and hyphens', () => {
		for (const gfx of ['frutguard', 'sgtpepper', 'garde_dnv', 'npc-2', 'A1']) {
			expect(isSafeNpcGfx(gfx)).toBe(true);
		}
	});

	it('rejects paths, separators, dots, encoded or empty values and non-strings', () => {
		for (const gfx of [
			'../x',
			'/x',
			'x/y',
			'x\\y',
			'x.y',
			'%2F',
			'x?y',
			'x#y',
			'x y',
			'',
			'a'.repeat(65),
			null,
			3,
			{}
		]) {
			expect(isSafeNpcGfx(gfx)).toBe(false);
		}
	});
});

describe('NPC portrait URL', () => {
	it('resolves /img/pnj/{gfx}.webp under the base URL', () => {
		expect(buildNpcPortraitUrl('frutguard', '/', {})).toBe('/img/pnj/frutguard.webp');
		expect(buildNpcPortraitUrl('frutguard', '/game/', {})).toBe('/game/img/pnj/frutguard.webp');
		expect(buildNpcPortraitUrl('frutguard', '/game', {})).toBe('/game/img/pnj/frutguard.webp');
	});

	it('uses the root base by default', () => {
		expect(buildNpcPortraitUrl('frutguard')).toBe('/img/pnj/frutguard.webp');
	});

	it('returns null for unsafe identifiers', () => {
		expect(buildNpcPortraitUrl('../secret', '/', {})).toBeNull();
		expect(buildNpcPortraitUrl(undefined, '/', {})).toBeNull();
	});

	it('appends an explicit cache version only when it is declared and safe', () => {
		expect(buildNpcPortraitUrl('frutguard', '/', { frutguard: 'a1b2c3' })).toBe('/img/pnj/frutguard.webp?v=a1b2c3');
		expect(buildNpcPortraitUrl('vegeguard', '/', { frutguard: 'a1b2c3' })).toBe('/img/pnj/vegeguard.webp');
		expect(buildNpcPortraitUrl('frutguard', '/', { frutguard: 'x&y=1' })).toBe('/img/pnj/frutguard.webp');
	});

	it('ignores inherited object keys', () => {
		expect(buildNpcPortraitUrl('constructor', '/', {})).toBe('/img/pnj/constructor.webp');
		expect(buildNpcPortraitUrl('toString', '/', {})).toBe('/img/pnj/toString.webp');
	});
});
