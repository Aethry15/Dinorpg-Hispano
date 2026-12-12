import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import type { PublicBrandVariant } from '@dinorpg/core/models/game/publicGameConfig.js';

import {
	getActiveGameEvents,
	getEasterSunday,
	getGameCalendarDate
} from '../../GameEvent/Service/gameEvent.service.js';

type BrandSignals = {
	globalWar: boolean;
	anniversary: boolean;
	halloween: boolean;
	christmasSeason: boolean;
};

export function selectBrandVariant(signals: BrandSignals): PublicBrandVariant {
	if (signals.globalWar) return 'war';
	if (signals.anniversary) return 'anniversary';
	if (signals.halloween) return 'halloween';
	if (signals.christmasSeason) return 'christmas';
	return 'classic';
}

export function getBrandVariant(date = new Date()): PublicBrandVariant {
	const activeEvents = getActiveGameEvents(date);
	const { year, month, day } = getGameCalendarDate(date);
	const easter = getEasterSunday(year);
	return selectBrandVariant({
		// Clan fights and narrative encounters do not provide a global war state.
		globalWar: false,
		anniversary: activeEvents.some(event => event.event === GameEvent.BIRTHDAY),
		halloween: activeEvents.some(event => event.event === GameEvent.HALLOWEEN),
		christmasSeason: month === 12 || month < easter.month || (month === easter.month && day <= easter.day)
	});
}
