import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { parseCondition } from '../../utils/conditions/parseConditions.js';
import type { DialogDefinition } from '../dialog.js';

const antraxov = { place: PlaceEnum.PALAIX_D_ANTRAXOV, gfx: 'antraxov', name: 'antraxov' } as const;
const grotox = { place: PlaceEnum.PALAIS_DU_GROTOX, gfx: 'grotox', name: 'grotox' } as const;

export const peaceConversations = {
	monisl_antraxov_seed: { ...antraxov, stage: 12 },
	monisl_antraxov_truce: { ...antraxov, stage: 13 },
	monisl_grotox_truce: { ...grotox, stage: 14 },
	monisl_peace_meeting: { place: PlaceEnum.RUINES_DE_CUSCOUZ, gfx: 'indiana', name: 'hindy', stage: 15 },
	monisl_grotox_pmi: grotox,
	monisl_antraxov_training: { ...antraxov, stage: 16 },
	monisl_antraxov_cure: antraxov,
	monisl_antraxov_glove: { ...antraxov, stage: 17 },
	monisl_pepper: { place: PlaceEnum.AVANT_POSTE_VEGETOX, gfx: 'sgtpepper', name: 'pepper' }
} as const;

export const peaceInterventions = [
	'end_antrax1',
	'end_grotox1',
	'end_antrax2',
	'end_grotox2',
	'end_antrax3',
	'end_grotox3',
	'end_grotox4',
	'end_antrax4',
	'end_grotox5',
	'end_antrax5',
	'end_come'
] as const;

export const peaceCast = [
	['frking', 'frutox', 'frutox', 'frutox'],
	['muking', 'mugard', 'mugard', 'mugard']
] as const;

export function isMonislPeaceDialog(id: string): id is keyof typeof peaceConversations {
	return Object.hasOwn(peaceConversations, id);
}

export const monislPeaceDialogs: DialogDefinition[] = Object.entries(peaceConversations).map(
	([id, { place, gfx, name }]) => ({
		id,
		place,
		name: name === 'hindy' ? 'npc.monislResearch.hindy' : 'npc.monislPeace.name.' + name,
		cond: parseCondition('active(monisl)+fx(monisl)'),
		pnj: { gfx, image: true, frame: 'speak', background: '1' },
		phases: {
			begin: {
				id: 'begin',
				text: 'npc.monislPeace.' + id + '.begin',
				...(id === 'monisl_pepper' ? { special: [{ type: 'missions' as const, group: 'capture' }] } : {})
			}
		},
		links: {}
	})
);
