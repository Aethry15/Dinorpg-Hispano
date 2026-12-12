import { describe, expect, it } from 'vitest';
import { PlaceEnum } from '../../src/models/enums/PlaceEnum.js';
import {
	calculatePvExp,
	GENERAL_COMBAT_XP_MULTIPLIER,
	getCombatZoneXpMultiplier,
	JUNGLE_COMBAT_XP_MULTIPLIER
} from '../../src/utils/dinozUtils.js';

describe('combat XP multipliers', () => {
	it('applies the 4x general multiplier in calculatePvExp', () => {
		expect(GENERAL_COMBAT_XP_MULTIPLIER).toBe(4);
		// Level 40 of 80 (initialMaxLevel 50): xpFactor = max(1.2 + 0.8 * 0.5, 80 / 50) = 1.6
		// With 10 monster XP: 10 * 1.6 * 4 = 64
		expect(calculatePvExp(10, 40, 80, 50)).toBe(64);
		// Level 1 of 80: xpFactor = 1.2 + 0.8 * (79/80) = 1.99 -> 10 * 1.99 * 4 = 79.6 -> 80
		expect(calculatePvExp(10, 1, 80, 50)).toBe(80);
	});

	it('doubles XP again (2x over new base, 8x total) only in Grumhel Forest / Jungle (MapZone.JUNGLE)', () => {
		expect(JUNGLE_COMBAT_XP_MULTIPLIER).toBe(2);
		for (const junglePlace of [
			PlaceEnum.FLEUVE_JUMIN,
			PlaceEnum.AUREE_DE_LA_FORET,
			PlaceEnum.CHEMIN_GLAUQUE,
			PlaceEnum.COLLINES_HANTEES,
			PlaceEnum.CAMP_KORGON,
			PlaceEnum.JUNGLE_SAUVAGE,
			PlaceEnum.PORTE_DE_SYLVENOIRE
		]) {
			expect(getCombatZoneXpMultiplier(junglePlace)).toBe(2);
		}

		for (const otherPlace of [
			PlaceEnum.DINOVILLE,
			PlaceEnum.FORCEBRUT,
			PlaceEnum.FOUTAINE_DE_JOUVENCE,
			PlaceEnum.PENTES_DE_BASALTE,
			PlaceEnum.ILE_WAIKIKI,
			PlaceEnum.FRONTIERE_CREPITANTE,
			PlaceEnum.TETE_DE_L_ILE,
			PlaceEnum.PORT_MONSTRUEUX,
			PlaceEnum.PORTAIL,
			null,
			undefined
		]) {
			expect(getCombatZoneXpMultiplier(otherPlace)).toBe(1);
		}
	});
});
