import { PlaceEnum } from '../../enums/PlaceEnum.js';
import type { MissionDefinition } from '../mission.js';
import type { MissionGoal } from '../missionGoal.js';
import type { MissionMonsterKey } from '../missionKey.js';

export const PEPPER_MISSION_GROUP = 'capture';
export const PEPPER_MISSION_IDS = ['mcapt1', 'mcapt2', 'mcapt3', 'mcapt4', 'mcapt5'] as const;
type PepperMissionId = (typeof PEPPER_MISSION_IDS)[number];

const port = PlaceEnum.PORT_MONSTRUEUX;
const frutox = PlaceEnum.AVANT_POSTE_FRUTOX;
const palace = PlaceEnum.PALAIS_DU_GROTOX;
const ruins = PlaceEnum.RUINES_DE_CUSCOUZ;
const elite = PlaceEnum.CAMP_D_ELITE;
const outpost = PlaceEnum.AVANT_POSTE_VEGETOX;

export function isPepperMission(key: string): key is PepperMissionId {
	return (PEPPER_MISSION_IDS as readonly string[]).includes(key);
}

const key = (mission: PepperMissionId, phase: string) => 'missions.capture.' + mission + '.' + phase;
const at = (place: PlaceEnum, hidden = false): MissionGoal => ({ type: 'AT', place, hidden });
const act = (mission: PepperMissionId, phase: string, place: PlaceEnum): MissionGoal => ({
	type: 'ACTION',
	place,
	actionKey: mission + '-' + phase,
	nameKey: key(mission, phase + '.name'),
	descriptionKey: key(mission, phase + '.text')
});
const talk = (mission: PepperMissionId, phase: string, place: PlaceEnum): MissionGoal => ({
	type: 'TALK',
	place,
	npcKey: phase === 'engineer' ? 'pepperEngineer' : 'sgtpepper',
	nameKey: key(mission, phase + '.name'),
	textKey: key(mission, phase + '.text')
});
const consume = (itemKey: string): MissionGoal => ({
	type: 'USE_ITEM',
	place: frutox,
	itemKey,
	quantity: 1,
	nameKey: 'missions.items.' + itemKey
});
const fight = (
	mission: PepperMissionId,
	phase: string,
	place: PlaceEnum,
	monster?: MissionMonsterKey,
	count = 1,
	text: { begin?: boolean; win?: boolean; speaker?: MissionMonsterKey } = {}
): MissionGoal => ({
	type: 'FIGHT_ACTION',
	fightAction: {
		place,
		actionKey: mission + '-' + phase,
		nameKey: key(mission, phase + '.name'),
		allyKeys: [],
		monsterKeys: monster ? Array<MissionMonsterKey>(count).fill(monster) : undefined,
		beginText: text.begin ? key(mission, phase + '.begin') : undefined,
		beginMonsterKey: text.speaker,
		winText: text.win ? key(mission, phase + '.win') : undefined
	}
});

function mission(id: PepperMissionId, goals: MissionGoal[], rewards: MissionDefinition['rewards']): MissionDefinition {
	const prior = PEPPER_MISSION_IDS[PEPPER_MISSION_IDS.indexOf(id) - 1];
	return {
		key: id,
		group: PEPPER_MISSION_GROUP,
		nameKey: key(id, 'name'),
		beginKey: key(id, 'begin'),
		endKey: key(id, 'end'),
		goals,
		rewards,
		labels: {},
		condition: prior ? 'mission(' + prior + ')' : null
	};
}

export const pepperMissions: MissionDefinition[] = [
	mission(
		'mcapt1',
		[
			fight('mcapt1', 'pushups', port, undefined, 1, { begin: true }),
			act('mcapt1', 'laps', palace),
			fight('mcapt1', 'attack', palace, undefined, 1, { win: true }),
			act('mcapt1', 'rocks', ruins),
			fight('mcapt1', 'seek', ruins, 'mugard', 4, { begin: true, win: true }),
			act('mcapt1', 'finish', elite)
		],
		[{ type: 'XP', value: 40 }]
	),
	mission(
		'mcapt2',
		[
			talk('mcapt2', 'engineer', frutox),
			consume('danger_detector'),
			fight('mcapt2', 'nest', frutox, 'minim2', 8, { begin: true }),
			act('mcapt2', 'inspect', frutox),
			consume('zippo'),
			act('mcapt2', 'disarm', frutox)
		],
		[{ type: 'XP', value: 50 }]
	),
	mission(
		'mcapt3',
		[
			at(PlaceEnum.FORCEBRUT, true),
			fight('mcapt3', 'forcebrut', PlaceEnum.FORCEBRUT, 'mosqui', 2),
			at(PlaceEnum.UNIVERSITE, true),
			fight('mcapt3', 'university', PlaceEnum.UNIVERSITE, 'mosqui', 1),
			at(PlaceEnum.COLLINES_ESCARPEES, true),
			fight('mcapt3', 'hills', PlaceEnum.COLLINES_ESCARPEES, 'mosqui', 2),
			at(PlaceEnum.PLACE_DU_MARCHE, true),
			fight('mcapt3', 'market', PlaceEnum.PLACE_DU_MARCHE, 'mosqui', 4),
			at(PlaceEnum.DINOPLAZA, true),
			fight('mcapt3', 'plaza', PlaceEnum.DINOPLAZA, 'mosqui', 1)
		],
		[{ type: 'GOLD', value: 3000 }]
	),
	mission(
		'mcapt4',
		[
			talk('mcapt4', 'first', outpost),
			talk('mcapt4', 'second', outpost),
			talk('mcapt4', 'third', outpost),
			fight('mcapt4', 'goupignon', PlaceEnum.DINOVILLE, 'goupi', 1, { begin: true, win: true, speaker: 'goupi' }),
			fight('mcapt4', 'piranha', PlaceEnum.MARAIS_COLLANT, 'pira', 4, { begin: true, win: true, speaker: 'pira' }),
			talk('mcapt4', 'failure', outpost)
		],
		[]
	),
	mission(
		'mcapt5',
		[talk('mcapt5', 'briefing', outpost), fight('mcapt5', 'horde', ruins, 'singm2', 5)],
		[
			{ type: 'EFFECT', effectKey: 'mcapt' },
			{ type: 'XP', value: 100 }
		]
	)
];
