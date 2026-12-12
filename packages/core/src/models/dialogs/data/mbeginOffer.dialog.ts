import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { parseCondition } from '../../utils/conditions/parseConditions.js';
import type { DialogDefinition } from '../dialog.js';

// The historical mport node uses gfx "filou" and declares no NPC id.
export const MBEGIN_OFFER_DIALOG_ID = 'monisl_mbegin_offer';

export const mbeginOfferDialog: DialogDefinition = {
	id: MBEGIN_OFFER_DIALOG_ID,
	place: PlaceEnum.PORT_MONSTRUEUX,
	name: 'npc.mbeginOffer.name',
	cond: parseCondition('active(monisl)+pos(mport)+fx(monisl)'),
	pnj: { gfx: 'filou', image: true, frame: 'speak', background: '1' },
	phases: {
		begin: { id: 'begin', text: 'npc.mbeginOffer.begin', next: ['listen'] },
		listen: { id: 'listen', text: 'npc.mbeginOffer.listen', next: ['yes'] },
		yes: { id: 'yes', text: 'npc.mbeginOffer.yes', next: ['mission'] },
		mission: { id: 'mission', text: 'npc.mbeginOffer.mission', next: ['accept'] },
		accepted: { id: 'accepted', text: 'npc.mbeginOffer.accepted' }
	},
	links: {
		listen: { id: 'listen', text: 'npc.mbeginOffer.askListen' },
		yes: { id: 'yes', text: 'npc.mbeginOffer.askYes' },
		mission: { id: 'mission', text: 'npc.mbeginOffer.askMission' },
		accept: { id: 'accept', text: 'npc.mbeginOffer.accept', target: 'accepted' }
	}
};
