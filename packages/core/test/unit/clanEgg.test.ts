import { describe, expect, it } from 'vitest';

import {
	CLAN_EGG_ITEM_IDS,
	CLAN_EGG_RANK_WEIGHTS,
	CLAN_EGG_RANKS,
	clanEggFightPerks,
	clanEggImmobilizeTurns,
	clanEggRaces,
	clanEggReviveHp,
	drawClanEggRace,
	drawClanEggRank,
	isClanEggGuarded,
	rollClanEggDrop
} from '../../src/models/clan/clanEgg.js';
import { raceList } from '../../src/models/dinoz/raceList.js';
import { ItemEffect } from '../../src/models/enums/ItemEffect.js';
import { itemList } from '../../src/models/items/itemList.js';

describe('clan championship eggs', () => {
	it('rank weights add up to 100 %', () => {
		const total = CLAN_EGG_RANKS.reduce((sum, rank) => sum + CLAN_EGG_RANK_WEIGHTS[rank], 0);
		expect(total).toBe(1000);
		expect(CLAN_EGG_RANK_WEIGHTS).toMatchObject({ F: 345, E: 250, D: 150, C: 100, B: 70, A: 50, S: 20, SS: 10, SSS: 5 });
	});

	it('draws each rank over its own slice of the roll', () => {
		const at = (n: number) => drawClanEggRank(() => n / 1000);
		expect(at(0)).toBe('F');
		expect(at(344)).toBe('F');
		expect(at(345)).toBe('E');
		expect(at(594)).toBe('E');
		expect(at(595)).toBe('D');
		expect(at(744)).toBe('D');
		expect(at(745)).toBe('C');
		expect(at(845)).toBe('B');
		expect(at(914)).toBe('B');
		expect(at(915)).toBe('A');
		expect(at(964)).toBe('A');
		expect(at(965)).toBe('S');
		expect(at(985)).toBe('SS');
		expect(at(994)).toBe('SS');
		expect(at(995)).toBe('SSS');
		expect(at(999)).toBe('SSS');
	});

	it('drops an egg 40 % of the time', () => {
		expect(rollClanEggDrop(() => 0.39)).not.toBeNull();
		expect(rollClanEggDrop(() => 0.4)).toBeNull();
		expect(rollClanEggDrop(() => 0.99)).toBeNull();
	});

	it('hatches normal races up to A and only demon races from S', () => {
		for (const rank of CLAN_EGG_RANKS) {
			const races = clanEggRaces(rank);
			const demon = ['S', 'SS', 'SSS'].includes(rank);
			expect(races.length).toBe(demon ? 7 : 21);
			expect(races.every(race => raceList[race].isDemon === demon)).toBe(true);
			expect(races).toContain(drawClanEggRace(rank, () => 0.999));
			expect(races).toContain(drawClanEggRace(rank, () => 0));
		}
	});

	it('has one openable inventory egg per rank', () => {
		for (const rank of CLAN_EGG_RANKS) {
			const item = Object.values(itemList).find(entry => entry.itemId === CLAN_EGG_ITEM_IDS[rank]);
			expect(item?.name).toBe(`clan_egg_${rank.toLowerCase()}`);
			expect(item?.canBeUsedNow).toBe(true);
			expect(item?.effect).toEqual({ category: ItemEffect.EGG, rank });
		}
	});

	it('gives each rank its own fight gains', () => {
		const gains = (rank: (typeof CLAN_EGG_RANKS)[number]) => {
			const p = clanEggFightPerks(rank);
			return [p.armor, p.healBonus, p.splashChance, p.lifeStealChance, p.guardTurns, p.immobilizeChance, p.canRevive, p.canShield];
		};
		expect(gains('F')).toEqual([1, 0, 0, 0, 0, 0, false, false]);
		expect(gains('E')).toEqual([0, 0.2, 0, 0, 0, 0, false, false]);
		expect(gains('D')).toEqual([0, 0, 0.15, 0, 0, 0, false, false]);
		expect(gains('C')).toEqual([0, 0, 0, 0.15, 0, 0, false, false]);
		expect(gains('B')).toEqual([0, 0, 0, 0, 4, 0, false, false]);
		expect(gains('A')).toEqual([0, 0, 0, 0, 0, 0, true, false]);
		expect(gains('S')).toEqual([0, 0, 0, 0, 0, 0.15, false, false]);
		expect(gains('SS')).toEqual([0, 0, 0, 0, 0, 0, false, true]);
		expect(gains('SSS')).toEqual([0, 0, 0, 0, 4, 0, true, true]);
	});

	it('spends the revive and the shield once per war', () => {
		expect(clanEggFightPerks('SSS', { revive: true, shield: false })).toMatchObject({ canRevive: false, canShield: true });
		expect(clanEggFightPerks('SSS', { revive: false, shield: true })).toMatchObject({ canRevive: true, canShield: false });
		expect(clanEggReviveHp(100)).toBe(50);
		expect(clanEggReviveHp(250)).toBe(125);
		expect(clanEggReviveHp(400)).toBe(150);
	});

	it('guards rank B for its first 4 turns, then shortens immobilization', () => {
		const b = clanEggFightPerks('B');
		expect(isClanEggGuarded(b)).toBe(true);
		expect(clanEggImmobilizeTurns(b)).toBe(0);
		b.turnsPlayed = 4;
		expect(isClanEggGuarded(b)).toBe(false);
		expect(clanEggImmobilizeTurns(b)).toBe(2);
		expect(clanEggImmobilizeTurns(clanEggFightPerks('F'))).toBe(3);
		expect(clanEggImmobilizeTurns(undefined)).toBe(3);
	});
});

describe('look and abilities of rank eggs', () => {
	it('gives the Dinoz of ranks S, SS and SSS one of three palettes of their own, and leaves the others as they are', async () => {
		const { clanEggLook } = await import('../../src/models/clan/clanEgg.js');
		const look = '2Am4Ztp8Rb1c0000';
		const palettes = (rank: string) => [0, 0.5, 0.99].map(roll => clanEggLook(rank, look, () => roll)[13]);
		expect(palettes('S')).toEqual(['A', 'B', 'C']);
		expect(palettes('SS')).toEqual(['D', 'E', 'F']);
		expect(palettes('SSS')).toEqual(['G', 'H', 'I']);
		expect(clanEggLook('SSS', look, () => 0)).toBe('2Am4Ztp8Rb1c0G00');
		expect(clanEggLook('A', look)).toBe(look);
		expect(clanEggLook(undefined, look)).toBe(look);
	});

	it('lists the abilities of each rank, SSS having those of SS, A and B', async () => {
		const { CLAN_EGG_RANK_PERKS } = await import('../../src/models/clan/clanEgg.js');
		expect(CLAN_EGG_RANK_PERKS.F).toEqual(['F']);
		expect(CLAN_EGG_RANK_PERKS.SSS).toEqual(['SS', 'A', 'B']);
	});
});
