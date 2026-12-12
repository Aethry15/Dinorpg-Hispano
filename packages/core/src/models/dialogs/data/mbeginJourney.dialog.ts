import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { parseCondition } from '../../utils/conditions/parseConditions.js';
import type { DialogDefinition } from '../dialog.js';

export const MBEGIN_PORT_DIALOG_ID = 'monisl_mbegin_port';
export const MBEGIN_COUSIN_DIALOG_ID = 'monisl_mbegin_cousin';

export function isMbeginJourneyDialog(dialogId: string): boolean {
	return dialogId === MBEGIN_PORT_DIALOG_ID || dialogId === MBEGIN_COUSIN_DIALOG_ID;
}

export const mbeginPortDialog: DialogDefinition = {
	id: MBEGIN_PORT_DIALOG_ID,
	place: PlaceEnum.PORT_MONSTRUEUX,
	name: 'npc.mbeginOffer.name',
	cond: parseCondition('active(monisl)+pos(mport)+fx(monisl)'),
	pnj: { gfx: 'filou', image: true, frame: 'speak', background: '1' },
	// The server selects the interaction from the persisted account stage.
	phases: { begin: { id: 'begin', text: 'npc.mbeginJourney.portIntro' } },
	links: {}
};

export const mbeginCousinDialog: DialogDefinition = {
	id: MBEGIN_COUSIN_DIALOG_ID,
	place: PlaceEnum.PLACE_DU_MARCHE,
	name: 'npc.mbeginJourney.cousin',
	cond: parseCondition('active(monisl)+pos(marche)+fx(monisl)'),
	pnj: mbeginPortDialog.pnj,
	phases: { begin: { id: 'begin', text: 'npc.mbeginJourney.marketIntro' } },
	links: {}
};
