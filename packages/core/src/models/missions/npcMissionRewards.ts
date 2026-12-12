/**
 * Rewards for finishing the whole mission list of an NPC (Papy Joe, Shaman Mou, Bao Bob...).
 *
 * - Each Dinoz that completes the last mission it had left with an NPC brings Witch Lola's potions to
 *   its account, more the higher its level (see `npcMissionsDinozPotions`).
 * - The first time any Dinoz of an account completes an NPC's whole list, the account also gets 300.
 *   An account that had already done it (before these rewards existed) or that had no room for the
 *   300 claims them from a chest shown at the NPC's place on the map.
 */
import { dialogDefinitions } from '../dialogs/data/index.js';
import { PlaceEnum } from '../enums/PlaceEnum.js';
import { Item } from '../items/itemList.js';
import { missionList } from './data/index.js';

/**
 * Potions a Dinoz brings when it completes an NPC's whole mission list, by its level then: up to 20,
 * 30; up to 30, 50; up to 40, 80; up to 50, 100; up to 60, 130; up to 70, 180; above (to 80), 220.
 */
export const NPC_MISSIONS_DINOZ_POTIONS_BY_LEVEL: readonly { upToLevel: number; potions: number }[] = [
	{ upToLevel: 20, potions: 30 },
	{ upToLevel: 30, potions: 50 },
	{ upToLevel: 40, potions: 80 },
	{ upToLevel: 50, potions: 100 },
	{ upToLevel: 60, potions: 130 },
	{ upToLevel: 70, potions: 180 },
	{ upToLevel: Infinity, potions: 220 }
];

export function npcMissionsDinozPotions(level: number): number {
	return NPC_MISSIONS_DINOZ_POTIONS_BY_LEVEL.find(bracket => level <= bracket.upToLevel)!.potions;
}

/** Potions an account gets the first time one of its Dinoz completes an NPC's whole mission list. */
export const NPC_MISSIONS_ACCOUNT_POTIONS = 300;
/** The reward: Witch Lola's potion. */
export const NPC_MISSIONS_REWARD_ITEM = Item.POTION_IRMA;

export interface NpcMissionList {
	/** The mission group, as the missions name it. */
	group: string;
	/** Keys of every mission of the list. */
	missionKeys: string[];
	/** Translation key of the NPC's name. */
	npcNameKey: string;
	/** Places where the NPC hands out the list. */
	places: PlaceEnum[];
}

/** The mission groups each dialog opens (a dialog opens them from one of its phases). */
function groupsOpenedBy(value: unknown, found: Set<string>): Set<string> {
	if (Array.isArray(value)) {
		for (const entry of value) groupsOpenedBy(entry, found);
	} else if (value && typeof value === 'object') {
		const entry = value as { type?: unknown; group?: unknown };
		if (entry.type === 'missions' && typeof entry.group === 'string') found.add(entry.group);
		for (const nested of Object.values(value)) groupsOpenedBy(nested, found);
	}
	return found;
}

function buildNpcMissionLists(): ReadonlyMap<string, NpcMissionList> {
	const lists = new Map<string, NpcMissionList>();
	for (const dialog of dialogDefinitions) {
		for (const group of groupsOpenedBy(dialog.phases, new Set())) {
			const missionKeys = missionList.filter(mission => mission.group === group).map(mission => mission.key);
			if (missionKeys.length === 0) continue;
			const list = lists.get(group) ?? { group, missionKeys, npcNameKey: dialog.name, places: [] };
			if (!list.places.includes(dialog.place)) list.places.push(dialog.place);
			lists.set(group, list);
		}
	}
	return lists;
}

/** Every NPC mission list, by mission group. */
export const NPC_MISSION_LISTS: ReadonlyMap<string, NpcMissionList> = buildNpcMissionLists();

/** Whether the completed missions cover the whole list of the group's NPC. */
export function completesNpcMissionList(group: string, completedMissionKeys: Iterable<string>): boolean {
	const list = NPC_MISSION_LISTS.get(group);
	if (!list) return false;
	const completed = new Set(completedMissionKeys);
	return list.missionKeys.every(key => completed.has(key));
}

/** The NPC mission lists handed out at a place. */
export function npcMissionListsAt(place: PlaceEnum): NpcMissionList[] {
	return [...NPC_MISSION_LISTS.values()].filter(list => list.places.includes(place));
}

/** How many potions fit, from `wanted`, in an inventory holding `held` of at most `max`. */
export function potionsThatFit(wanted: number, held: number, max: number): number {
	return Math.max(0, Math.min(wanted, max - held));
}
