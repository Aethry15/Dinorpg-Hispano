import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { parseCondition } from '../../utils/conditions/parseConditions.js';
import type { DialogDefinition } from '../dialog.js';

const encounters = {
	monisl_frutox_palace: { place: PlaceEnum.PALAIS_DU_GROTOX, gfx: 'frutguard', name: 'frutox' },
	monisl_grotox_challenge: { place: PlaceEnum.PALAIS_DU_GROTOX, gfx: 'grotox', name: 'grotox' },
	monisl_grotox_treaty: { place: PlaceEnum.PALAIS_DU_GROTOX, gfx: 'grotox', name: 'grotox' },
	monisl_hindy_passage: { place: PlaceEnum.RUINES_DE_CUSCOUZ, gfx: 'indiana', name: 'hindy' },
	monisl_elite_guard: { place: PlaceEnum.CAMP_D_ELITE, gfx: 'vegeguard', name: 'vegetox' },
	monisl_vegetox_palace: { place: PlaceEnum.PALAIX_D_ANTRAXOV, gfx: 'vegeguard', name: 'vegetox' }
} as const;

export type MonislWarDialogId = keyof typeof encounters;

export function isMonislWarDialog(id: string): id is MonislWarDialogId {
	return Object.hasOwn(encounters, id);
}

export const monislWarDialogs: DialogDefinition[] = Object.entries(encounters).map(([id, { place, gfx, name }]) => ({
	id,
	place,
	name: name === 'hindy' ? 'npc.monislResearch.hindy' : 'npc.monislWar.name.' + name,
	cond: parseCondition('active(monisl)+fx(monisl)'),
	pnj: { gfx, image: true, frame: 'speak', background: '1' },
	phases: { begin: { id: 'begin', text: 'npc.monislWar.' + id + '.begin' } },
	links: {}
}));
