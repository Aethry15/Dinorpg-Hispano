/**
 * Random Dinoz-versus-monster fights for the home page. Nothing here reaches the server:
 * the encounter is drawn from the game data and the blows are made up for the animation.
 */
import { raceList } from '@dinorpg/core/models/dinoz/raceList.js';
import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { MapZone } from '@dinorpg/core/models/enums/MapZone.js';
import {
	DinoAction,
	EmoteBehaviour,
	EmoteList,
	EntranceEffect,
	FinishState,
	type preFightLoader,
	type transpiled
} from '@dinorpg/core/models/fight/transpiler.js';
import { monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';

import {
	resolveFightingPlace,
	resolveMonsterDisplay,
	resolveMonsterName,
	resolveSkillName,
	resolveSkillVisualEffect
} from './transpileFight.js';
import type { TFunction } from './translateFightStep';

export interface ShowcaseFight {
	fight: preFightLoader;
	dinoz: string;
	monster: string;
	/** Key of the place under `place.name` in the locale files. */
	place: string;
	/** Attack skills the Dinoz knows: on each of its turns it uses one of them half of the time. */
	skills: Skill[];
}

type Random = () => number;

const DINOZ = 0;
const MONSTER = 1;
const DISPLAY_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const DINOZ_NAMES = ['Brizna', 'Tizón', 'Nube', 'Chispa', 'Roca', 'Menta', 'Ámbar', 'Coco', 'Trueno', 'Luna', 'Kiwi', 'Rayo'];

/**
 * Backgrounds bundled in @eternaltwin/dinorpg_animations 1.0.10 (src/gfx/backgrounds.js) that
 * belong to an outdoor place. The renderer draws an empty scene for any other key, so a place
 * is only used when its background is listed here. showcaseFight.test.ts checks this list
 * against the installed package.
 */
export const SHOWCASE_BACKGROUNDS: ReadonlySet<string> = new Set(
	(
		's_port s_papy s_frcbrt s_dnv s_univ s_fountj s_colesc s_auree s_chemin s_collin s_fleuve s_camp s_jungle ' +
		's_garde s_chutes s_baobob s_dome swp_clear s_corail s_ilewkk s_plaza villa s_pentes s_forges s_rashpk ' +
		's_fosslv s_vener s_tunel cavern2 s_desertEnt desert1 desert5 s_king s_pylon s_syphon s_campRogues s_devor ' +
		's_campWanwans s_caushEnt i_rocher i_pont i_porte i_cite i_lacroc i_plaine snow2 i_mont snow4 i_voie ' +
		'i_observ i_ville1 i_ville2 i_sommet i_palais i_lac m_port m_grotox m_antraxov s_totem'
	).split(' ')
);

const WILD_ZONES: readonly MapZone[] = [
	MapZone.DINOLAND,
	MapZone.DINOWEST,
	MapZone.JUNGLE,
	MapZone.ILES,
	MapZone.GTOUTCHAUD,
	MapZone.STEPPE,
	MapZone.NIMBAO,
	MapZone.ILEMONSTRE
];

/** Share of the Dinoz's turns on which it uses a skill it knows. */
export const SKILL_CHANCE = 0.5;

/** Attack skills with an effect of their own in the renderer, by the element a Dinoz is born with. */
export const SHOWCASE_SKILLS: Readonly<Record<number, readonly Skill[]>> = {
	[ElementType.FIRE]: [Skill.SOUFFLE_ARDENT, Skill.BOULE_DE_FEU, Skill.COULEE_DE_LAVE, Skill.METEORES],
	[ElementType.WOOD]: [Skill.LANCEUR_DE_GLAND, Skill.SECOUSSE],
	[ElementType.WATER]: [Skill.CANON_A_EAU, Skill.GEL, Skill.DELUGE, Skill.RAYON_KAAR_SHER],
	[ElementType.LIGHTNING]: [Skill.FOUDRE, Skill.ECLAIR_SINUEUX, Skill.CREPUSCULE_FLAMBOYANT],
	[ElementType.AIR]: [Skill.MISTRAL, Skill.TORNADE, Skill.DISQUE_VACUUM, Skill.NUAGE_TOXIQUE]
};

const races = Object.values(raceList).filter(race => !race.isDemon && race.price > 0);
// Hidden places and "go to" entries are steps of a journey, not somewhere a fight is shown.
const stages = Object.values(placeListv2).filter(
	place =>
		!('hide' in place && place.hide) &&
		!('gotoPlaceId' in place) &&
		place.background !== undefined &&
		SHOWCASE_BACKGROUNDS.has(place.background)
);
const encounters = Object.values(monsterList)
	.filter(
		monster =>
			!monster.boss &&
			!monster.special &&
			!monster.noMove &&
			!monster.events?.length &&
			// Only monsters met in the wild: scripted opponents have no odds or no zone.
			monster.odds > 0 &&
			monster.zones.length > 0 &&
			monster.zones.every(zone => WILD_ZONES.includes(zone)) &&
			// Both Minimouk entries borrow another monster's animation at half size.
			!monster.name.startsWith('minim')
	)
	.map(monster => {
		const own = monster.places?.length ? stages.filter(place => monster.places!.includes(place.placeId)) : [];
		return { monster, places: own.length ? own : stages.filter(place => monster.zones.includes(place.map)) };
	})
	.filter(encounter => encounter.places.length);

function pick<T>(items: readonly T[], random: Random): T {
	return items[Math.min(items.length - 1, Math.floor(random() * items.length))]!;
}

/** Same recipe as the shop: race letters, eleven random traits, default palette and no rare trait. */
function randomDinozDisplay(swfLetter: string, random: Random): string {
	let display = swfLetter;
	for (let i = 0; i < 11; i++) display += pick([...DISPLAY_ALPHABET], random);
	return display + '000';
}

/** The element the race starts with the most points in. */
function nativeElement(race: (typeof races)[number]): ElementType {
	const points: [ElementType, number][] = [
		[ElementType.FIRE, race.nbrFire],
		[ElementType.WOOD, race.nbrWood],
		[ElementType.WATER, race.nbrWater],
		[ElementType.LIGHTNING, race.nbrLightning],
		[ElementType.AIR, race.nbrAir]
	];
	return points.reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

/** Two skills of the Dinoz's element, as a young Dinoz would have learnt. */
function learnSkills(race: (typeof races)[number], random: Random): Skill[] {
	const known = [...SHOWCASE_SKILLS[nativeElement(race)]!];
	while (known.length > 2) known.splice(Math.floor(random() * known.length), 1);
	return known;
}

export function createShowcaseFight(t: TFunction, random: Random = Math.random): ShowcaseFight {
	const { monster, places } = pick(encounters, random);
	// A place without a name in any locale would show its raw key in the caption.
	const named = places.filter(candidate => t(`place.name.${candidate.name}`) !== `place.name.${candidate.name}`);
	const place = pick(named.length ? named : places, random);
	const stage = resolveFightingPlace(place.placeId);
	const dinoz = pick(DINOZ_NAMES, random);
	const race = pick(races, random);
	const skills = learnSkills(race, random);
	const monsterName = resolveMonsterName(monster.name, t);
	const maxLife = [90 + Math.floor(random() * 70), Math.min(Math.max(monster.hp, 20), 160)];
	const life = [...maxLife];

	const history: transpiled[] = [
		{
			action: DinoAction.ADD,
			fighter: {
				props: [],
				dino: true,
				life: maxLife[DINOZ]!,
				maxLife: maxLife[DINOZ],
				name: dinoz,
				side: true,
				scale: maxLife[DINOZ]! / 100,
				fid: DINOZ,
				gfx: randomDinozDisplay(race.swfLetter, random),
				entrance: EntranceEffect.RUN
			}
		},
		{
			action: DinoAction.ADD,
			fighter: {
				props: monster.dark ? ['Dark'] : [],
				dino: false,
				life: maxLife[MONSTER]!,
				maxLife: maxLife[MONSTER],
				name: monsterName,
				side: false,
				scale: (monster.size ?? 100) / 100,
				fid: MONSTER,
				gfx: resolveMonsterDisplay(monster.name, monster.display),
				entrance: monster.entrance ?? EntranceEffect.RUN
			}
		},
		{ action: DinoAction.EMOTE, fids: [DINOZ], emote: EmoteList.Angry, behaviour: EmoteBehaviour.Bounce },
		{ action: DinoAction.WAIT, time: 500 }
	];

	// The Dinoz hits harder than the monster, so it is always the one left standing.
	let attacker = random() < 0.6 ? DINOZ : MONSTER;
	for (let blow = 0; blow < 12 && life[DINOZ]! > 0 && life[MONSTER]! > 0; blow++) {
		const target = attacker === DINOZ ? MONSTER : DINOZ;
		const share = attacker === DINOZ ? 0.28 + random() * 0.3 : 0.06 + random() * 0.14;
		const damages = Math.max(1, Math.round(maxLife[target]! * share));
		life[target]! -= damages;
		if (attacker === DINOZ && random() < SKILL_CHANCE) {
			// Announced and drawn the way a real fight shows a skill.
			const used = pick(skills, random);
			const skill = skillList[used];
			history.push(
				{ action: DinoAction.ANNOUNCE, fid: attacker, message: resolveSkillName(used, t) },
				{
					action: DinoAction.SKILL,
					skill: resolveSkillVisualEffect(used),
					details: {
						fid: attacker,
						targets: [{ id: target, life: damages }],
						color: skill.color,
						speed: skill.speed,
						radius: skill.radius,
						power: skill.power,
						type: skill.fxType,
						fx: skill.fx,
						anim: skill.anim
					}
				}
			);
			if (life[target]! <= 0) history.push({ action: DinoAction.DEAD, fid: target });
		} else {
			history.push(
				{ action: DinoAction.GOTO, fid: attacker, tid: target },
				{ action: DinoAction.DAMAGES, fid: attacker, tid: target, damages }
			);
			if (life[target]! <= 0) history.push({ action: DinoAction.DEAD, fid: target });
			history.push({ action: DinoAction.RETURN, fid: attacker });
		}
		attacker = target;
	}
	history.push({ action: DinoAction.WAIT, time: 300 });
	history.push({ action: DinoAction.FINISH, left: FinishState.STAND, right: FinishState.STAND });

	return {
		fight: { bg: stage?.bg, top: stage?.top, bottom: stage?.bottom, ground: stage?.ground, history },
		dinoz,
		monster: monsterName,
		place: place.name,
		skills
	};
}
