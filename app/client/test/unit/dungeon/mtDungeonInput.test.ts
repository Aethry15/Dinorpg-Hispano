import { afterEach, expect, it } from 'vitest';

import { mtDungeonKeyboardDirection, preventMtButtonRepeat } from '../../../src/components/dungeon/mtDungeonInput.js';

afterEach(() => document.body.replaceChildren());

function from(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true, ...init });
	let direction: ReturnType<typeof mtDungeonKeyboardDirection>;
	window.addEventListener(
		'keydown',
		e => {
			direction = mtDungeonKeyboardDirection(e);
		},
		{ once: true }
	);
	target.dispatchEvent(event);
	return direction;
}

it.each([
	['ArrowUp', 'north'],
	['W', 'north'],
	['z', 'north'],
	['s', 'south'],
	['a', 'west'],
	['q', 'west'],
	['ArrowLeft', 'west'],
	['d', 'east'],
	['ArrowRight', 'east'],
	['ArrowDown', 'south'],
	['Home', undefined]
])('maps %s to the historical movement', (key, expected) => {
	expect(from(document.body, key!)).toBe(expected);
});

it.each(['input', 'button', 'a', '[contenteditable]', '[role=slider]', '[role=dialog]'])(
	'does not intercept movement keys within %s controls',
	selector => {
		document.body.innerHTML =
			'<input><button><span></span></button><a href="#fixture"></a><div contenteditable></div><div role="slider"></div><div role="dialog"><span></span></div>';
		const el = document.querySelector(selector)!;
		expect(from(el.firstElementChild ?? el, 'ArrowLeft')).toBeUndefined();
	}
);

it.each([{ repeat: true }, { isComposing: true }, { ctrlKey: true }, { shiftKey: true }])(
	'ignores repeating, composing or modified movement',
	init => {
		expect(from(document.body, 'ArrowLeft', init)).toBeUndefined();
	}
);

it('cancels only repeated native button activation', () => {
	const button = document.createElement('button');
	button.addEventListener('keydown', preventMtButtonRepeat);
	for (const key of ['Enter', ' ']) {
		expect(button.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, repeat: true }))).toBe(false);
		expect(button.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))).toBe(true);
	}
});
