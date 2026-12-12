import { expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import de from '../../../src/i18n/locales/DE.json';
import en from '../../../src/i18n/locales/EN.json';
import es from '../../../src/i18n/locales/ES.json';
import fr from '../../../src/i18n/locales/FR.json';

const cases = [
	['de', de, 'Dungeonansicht', 'Irma-Trank', 'Irma-Tränke'],
	['en', en, 'Dungeon view', 'Irma Potion', 'Irma Potions'],
	['es', es, 'Vista de la mazmorra', 'Poción de la Bruja Lola', 'pociones de la Bruja Lola'],
	['fr', fr, 'Vue du donjon', 'potion d’Irma', 'potions d’Irma']
] as const;

it.each(cases)(
	'loads the public dungeon UI for %s without falling back to another catalog',
	(locale, messages, label) => {
		expect(Object.keys(messages.dungeon).sort()).toEqual(Object.keys(fr.dungeon).sort());
		const { global } = createI18n({
			legacy: false,
			locale,
			fallbackLocale: false,
			messages: { [locale]: { dungeon: messages.dungeon } }
		});
		expect(global.t('dungeon.viewLabel')).toBe(label);
		for (const key of [
			'exploration',
			'controls',
			'north',
			'east',
			'south',
			'west',
			'stairUp',
			'stairDown',
			'continue',
			'viewLoadFailed',
			'refreshView',
			'suspended',
			'inventoryLimit',
			'entryTextUnavailable'
		]) {
			expect(global.te('dungeon.' + key)).toBe(true);
			expect(global.t('dungeon.' + key)).not.toBe('dungeon.' + key);
		}
	}
);

it.each(cases)(
	'interpolates public strings and resolves the correct Irma number for %s',
	(locale, messages, _label, one, many) => {
		const { global } = createI18n({
			legacy: false,
			locale,
			fallbackLocale: false,
			messages: { [locale]: { dungeon: messages.dungeon } }
		});
		expect(global.t('dungeon.irmaUsedOne', { count: 1 })).toContain('1 ' + one + ' ');
		expect(global.t('dungeon.irmaUsedMany', { count: 3 })).toContain('3 ' + many + ' ');
		expect(global.t('dungeon.goldPickup', { amount: 217 })).toContain('217');
		expect(global.t('dungeon.level', { level: 12 })).toContain('-12');
		expect(global.t('dungeon.requestFailed', { status: 409 })).toContain('409');
		expect(global.t('dungeon.keys.lockedDoor', { key: 'fixture-key' })).toContain('fixture-key');
	}
);
