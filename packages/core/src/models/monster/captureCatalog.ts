import type { MonsterKey } from './monsterKey.js';
import { monsterByKey } from './monsterKeyMap.js';
import type { Monster } from './monsterList.js';

// Motion Twin 8b8e2f2, monsters.xml and Monster.hx:84. Use species identity, never the display name.
const authorizedKeys = [
	'goupi',
	'goupi2',
	'goupi3',
	'wolf',
	'gluon',
	'gvert',
	'coq',
	'pirask',
	'flam',
	'goblin',
	'barche',
	'cobra',
	'pira2',
	'pira',
	'kazka',
	'anguil',
	'korgon',
	'ronciv',
	'bat',
	'grdien',
	'worm2',
	'worm',
	'scorp',
	'cactus',
	'gropi',
	'mimic',
	'earth2',
	'minimo',
	'mantoo',
	'mosqui',
	'ffrutx',
	'groms',
	'ecu',
	'grom2',
	'lapouf'
] as const satisfies readonly MonsterKey[];

const authorizedSpecies = new Set<string>(authorizedKeys.map(key => monsterByKey[key].id));

export function isAuthorizedCaptureSpecies(id: unknown): id is Monster {
	return typeof id === 'string' && authorizedSpecies.has(id);
}
