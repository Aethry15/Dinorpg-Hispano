const movementKeys = new Map([
	['arrowup', 'north'],
	['z', 'north'],
	['w', 'north'],
	['arrowdown', 'south'],
	['s', 'south'],
	['arrowleft', 'west'],
	['q', 'west'],
	['a', 'west'],
	['arrowright', 'east'],
	['d', 'east']
] as const);

const interactive = [
	'input',
	'textarea',
	'select',
	'button',
	'a[href]',
	'summary',
	'[contenteditable]:not([contenteditable="false"])',
	'dialog',
	'[role="dialog"]',
	'[role="alertdialog"]',
	'[role="button"]',
	'[role="textbox"]',
	'[role="combobox"]',
	'[role="slider"]',
	'[role="listbox"]',
	'[role="menu"]',
	'[tabindex]'
].join(',');

export function mtDungeonKeyboardDirection(event: KeyboardEvent) {
	if (
		event.defaultPrevented ||
		event.repeat ||
		event.isComposing ||
		event.altKey ||
		event.ctrlKey ||
		event.metaKey ||
		event.shiftKey
	)
		return undefined;
	if (event.composedPath().some(target => target instanceof Element && target.closest(interactive))) return undefined;
	return movementKeys.get(event.key.toLowerCase() as Parameters<typeof movementKeys.get>[0]);
}

export function preventMtButtonRepeat(event: KeyboardEvent): void {
	if (
		event.repeat &&
		(event.key === 'Enter' || event.key === ' ') &&
		event.target instanceof Element &&
		event.target.closest('button')
	)
		event.preventDefault();
}
