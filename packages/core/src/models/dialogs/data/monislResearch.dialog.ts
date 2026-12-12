import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { parseCondition } from '../../utils/conditions/parseConditions.js';
import type { DialogDefinition } from '../dialog.js';

export const MONISL_HINDY_DIALOG_ID = 'monisl_hindy';
export const MONISL_HINDY_CUSCOUZ_DIALOG_ID = 'monisl_hindy_cuzcus';
export const MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID = 'monisl_hindy_after_cuzcus';
export const MONISL_MAYINCA_DIALOG_ID = 'monisl_mayinca';

export function isMonislResearchDialog(id: string): boolean {
	return (
		id === MONISL_HINDY_DIALOG_ID ||
		id === MONISL_HINDY_CUSCOUZ_DIALOG_ID ||
		id === MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID ||
		id === MONISL_MAYINCA_DIALOG_ID
	);
}

export const monislHindyDialog: DialogDefinition = {
	id: MONISL_HINDY_DIALOG_ID,
	place: PlaceEnum.FORET_KAZE_KAMI,
	name: 'npc.monislResearch.hindy',
	cond: parseCondition('active(monisl)+fx(monisl)'),
	pnj: { gfx: 'indiana', image: true, frame: 'speak', background: '1' },
	phases: { begin: { id: 'begin', text: 'npc.monislResearch.forest' } },
	links: {}
};

export const monislMayincaDialog: DialogDefinition = {
	id: MONISL_MAYINCA_DIALOG_ID,
	place: PlaceEnum.UNIVERSITE,
	name: 'npc.monislResearch.mayinca',
	cond: parseCondition('active(monisl)+fx(monisl)'),
	pnj: { gfx: 'mayinca', image: true, frame: 'speak', background: '1' },
	phases: { begin: { id: 'begin', text: 'npc.monislResearch.university' } },
	links: {}
};

export const monislHindyCuzcusDialog: DialogDefinition = {
	id: MONISL_HINDY_CUSCOUZ_DIALOG_ID,
	place: PlaceEnum.RUINES_DE_CUSCOUZ,
	name: monislHindyDialog.name,
	cond: monislHindyDialog.cond,
	pnj: monislHindyDialog.pnj,
	phases: { begin: { id: 'begin', text: 'npc.monislResearch.ruins' } },
	links: {}
};

export const monislHindyAfterCuzcusDialog: DialogDefinition = {
	...monislHindyCuzcusDialog,
	id: MONISL_HINDY_AFTER_CUSCOUZ_DIALOG_ID,
	phases: { begin: { id: 'begin', text: 'npc.monislResearch.cuzcusTreasure' } }
};
