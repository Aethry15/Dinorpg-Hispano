import { PlaceEnum } from '../../enums/PlaceEnum.js';
import { parseCondition } from '../../utils/conditions/parseConditions.js';
import type { DialogDefinition } from '../dialog.js';

// Introductory mport phases from Motion Twin, DinoRPG/xml/*/dialogs/monisl.xml (8b8e2f2).
export const MONISL_FRUTOX_GUARD = 'monisl_frutguard';
export const MONISL_VEGETOX_GUARD = 'monisl_vegeguard';
export const monislGuardCondition = parseCondition('active(monisl)+pos(mport)+fx(monisl)+!fx(cuzmal)');

export function isMonislGuardDialog(dialogId: string): boolean {
	return dialogId === MONISL_FRUTOX_GUARD || dialogId === MONISL_VEGETOX_GUARD;
}

export const monislFrutoxGuardDialog: DialogDefinition = {
	id: MONISL_FRUTOX_GUARD,
	place: PlaceEnum.PORT_MONSTRUEUX,
	name: 'npc.monislFrutoxGuard.name',
	cond: monislGuardCondition,
	pnj: { gfx: 'frutguard', image: true, frame: 'speak', background: '1' },
	phases: {
		begin: { id: 'begin', text: 'npc.monislFrutoxGuard.begin', next: ['why'] },
		why: { id: 'why', text: 'npc.monislFrutoxGuard.why' }
	},
	links: {
		why: { id: 'why', text: 'npc.monislFrutoxGuard.askWhy' }
	}
};

export const monislVegetoxGuardDialog: DialogDefinition = {
	id: MONISL_VEGETOX_GUARD,
	place: PlaceEnum.PORT_MONSTRUEUX,
	name: 'npc.monislVegetoxGuard.name',
	cond: monislGuardCondition,
	pnj: { gfx: 'vegeguard', image: true, frame: 'speak', background: '1' },
	phases: {
		begin: { id: 'begin', text: 'npc.monislVegetoxGuard.begin', next: ['where'] },
		where: { id: 'where', text: 'npc.monislVegetoxGuard.where', next: ['ok'] },
		ok: { id: 'ok', text: 'npc.monislVegetoxGuard.ok' }
	},
	links: {
		where: { id: 'where', text: 'npc.monislVegetoxGuard.askWhere' },
		ok: { id: 'ok', text: 'npc.monislVegetoxGuard.askOk' }
	}
};
