import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';

import gameConfig from '../../config/game.config.js';
import { getGameEventDateRange } from '../../GameEvent/Service/gameEvent.service.js';

const protectedEvents = new Set([GameEvent.CHRISTMAS, GameEvent.EASTER, GameEvent.BIRTHDAY, GameEvent.VALENTINE]);

export function overlapsProtectedEvent(startAt: Date, endAt: Date): boolean {
	for (let year = startAt.getUTCFullYear(); year <= endAt.getUTCFullYear(); year++) {
		for (const event of gameConfig.events) {
			if (!protectedEvents.has(event.event)) continue;
			const range = getGameEventDateRange(event, new Date(Date.UTC(year, 0, 1)));
			if (!range) continue;
			const start = Date.UTC(range.start.year, range.start.month - 1, range.start.day);
			const end = Date.UTC(range.end.year, range.end.month - 1, range.end.day + 1);
			if (startAt.getTime() < end && endAt.getTime() > start) return true;
		}
	}
	return false;
}
