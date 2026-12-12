import { describe, expect, it } from 'vitest';

import { PlaceEnum } from '../../src/models/enums/PlaceEnum.js';
import { missionList } from '../../src/models/missions/data/index.js';
import {
	completesNpcMissionList,
	NPC_MISSION_LISTS,
	npcMissionsDinozPotions,
	npcMissionListsAt,
	potionsThatFit
} from '../../src/models/missions/npcMissionRewards.js';

describe('NPC mission list rewards', () => {
	it('finds every NPC that hands out a mission list, with its place and name', () => {
		const groups = new Set(missionList.map(mission => mission.group));
		expect(new Set(NPC_MISSION_LISTS.keys())).toEqual(groups);
		for (const list of NPC_MISSION_LISTS.values()) {
			expect(list.places.length).toBeGreaterThan(0);
			expect(list.npcNameKey).not.toBe('');
		}
		expect(NPC_MISSION_LISTS.get('papy_joe')?.places).toEqual([PlaceEnum.PAPY_JOE]);
		expect(npcMissionListsAt(PlaceEnum.PAPY_JOE).map(list => list.group)).toEqual(['papy_joe']);
	});

	it('counts a list as complete only when every one of its missions is', () => {
		const keys = NPC_MISSION_LISTS.get('papy_joe')!.missionKeys;
		expect(completesNpcMissionList('papy_joe', keys)).toBe(true);
		expect(completesNpcMissionList('papy_joe', keys.slice(1))).toBe(false);
		expect(completesNpcMissionList('papy_joe', [...keys, 'other'])).toBe(true);
		expect(completesNpcMissionList('unknown', keys)).toBe(false);
	});

	it('gives a Dinoz more potions the higher its level', () => {
		expect([1, 20, 21, 30, 31, 40, 41, 50, 51, 60, 61, 70, 71, 80].map(npcMissionsDinozPotions)).toEqual([
			30, 30, 50, 50, 80, 80, 100, 100, 130, 130, 180, 180, 220, 220
		]);
	});

	it('fits potions in the room the inventory has left', () => {
		expect(potionsThatFit(300, 0, 999)).toBe(300);
		expect(potionsThatFit(300, 800, 999)).toBe(199);
		expect(potionsThatFit(50, 999, 999)).toBe(0);
	});
});
