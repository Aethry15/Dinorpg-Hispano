import { GameEvent, GameTheme } from '@dinorpg/core/models/game/gameEvents.js';
import fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { configRoutes } from '../../src/config/Routes/config.routes.js';
import { getBrandVariant, selectBrandVariant } from '../../src/config/Service/brandVariant.service.js';
import { getActiveGameEvents, getCurrentGameTheme } from '../../src/GameEvent/Service/gameEvent.service.js';

const calendar = vi.hoisted(() => ({ zone: 'UTC', anniversary: true }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			general: {
				...config.general,
				get gameTimeZone() {
					return calendar.zone;
				}
			},
			get events() {
				return calendar.anniversary ? config.events : config.events.filter(event => event.event !== GameEvent.BIRTHDAY);
			}
		}
	};
});

beforeEach(() => {
	calendar.zone = 'UTC';
	calendar.anniversary = true;
});

describe('brand variant priorities', () => {
	it.each([
		[{ globalWar: true, anniversary: true, halloween: true, christmasSeason: true }, 'war'],
		[{ globalWar: false, anniversary: true, halloween: true, christmasSeason: true }, 'anniversary'],
		[{ globalWar: false, anniversary: false, halloween: true, christmasSeason: true }, 'halloween'],
		[{ globalWar: false, anniversary: false, halloween: false, christmasSeason: true }, 'christmas'],
		[{ globalWar: false, anniversary: false, halloween: false, christmasSeason: false }, 'classic']
	])('selects the highest ratified brand for %j', (signals, variant) => {
		expect(selectBrandVariant(signals)).toBe(variant);
	});

	it('uses the existing anniversary even when the game theme is for April Fools', () => {
		const date = new Date('2027-04-01T12:00:00Z');
		expect(getActiveGameEvents(date).map(event => event.event)).toEqual([GameEvent.APRIL_FOOLS, GameEvent.BIRTHDAY]);
		expect(getCurrentGameTheme(date)).toBe(GameTheme.APRIL_FOOLS);
		expect(getBrandVariant(date)).toBe('anniversary');
	});

	it('preserves the anniversary endpoints and does not extend the existing Halloween event', () => {
		expect(getBrandVariant(new Date('2027-01-06T23:59:59Z'))).toBe('christmas');
		expect(getBrandVariant(new Date('2027-01-07T00:00:00Z'))).toBe('anniversary');
		expect(getBrandVariant(new Date('2027-07-11T23:59:59Z'))).toBe('anniversary');
		expect(getBrandVariant(new Date('2027-07-12T00:00:00Z'))).toBe('classic');
		expect(getBrandVariant(new Date('2027-10-31T12:00:00Z'))).toBe('halloween');
		expect(getBrandVariant(new Date('2027-11-01T00:00:00Z'))).toBe('classic');
	});
});

describe('brand seasonal calendar', () => {
	it('starts at midnight in the server zone and continues across the year boundary', () => {
		calendar.zone = 'Europe/Paris';
		expect(getBrandVariant(new Date('2026-11-30T22:59:59.999Z'))).toBe('classic');
		expect(getBrandVariant(new Date('2026-11-30T23:00:00Z'))).toBe('christmas');
		expect(getBrandVariant(new Date('2026-12-26T12:00:00Z'))).toBe('christmas');
		expect(getBrandVariant(new Date('2026-12-31T23:00:00Z'))).toBe('christmas');
		calendar.zone = 'UTC';
		expect(getBrandVariant(new Date('2026-11-30T23:00:00Z'))).toBe('classic');
		expect(getBrandVariant(new Date('2026-12-01T00:00:00Z'))).toBe('christmas');
	});

	it('includes Easter Sunday in a local date while leaving the game event active through Monday', () => {
		// Isolate the lower-priority season from the real anniversary. The overlap is tested above.
		calendar.anniversary = false;
		calendar.zone = 'Europe/Paris';
		const sunday = new Date('2027-03-28T21:59:59.999Z');
		const monday = new Date('2027-03-28T22:00:00Z');
		expect(getBrandVariant(sunday)).toBe('christmas');
		expect(getBrandVariant(monday)).toBe('classic');
		expect(getActiveGameEvents(monday).map(event => event.event)).toContain(GameEvent.EASTER);
		expect(getCurrentGameTheme(monday)).toBe(GameTheme.EASTER);
	});

	it('uses the changing Easter date in the calendar year of the server', () => {
		calendar.anniversary = false;
		expect(getBrandVariant(new Date('2028-03-29T12:00:00Z'))).toBe('christmas');
		expect(getBrandVariant(new Date('2028-04-16T23:59:59.999Z'))).toBe('christmas');
		expect(getBrandVariant(new Date('2028-04-17T00:00:00Z'))).toBe('classic');
	});
});

it('serves only the server-selected brand without shared caching or a client override', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
	const server = fastify();
	try {
		await server.register(configRoutes, { prefix: '/api' });
		const response = await server.inject('/api/brand?variant=war&date=2026-10-31');
		expect(response.statusCode).toBe(200);
		expect(response.headers['cache-control']).toBe('no-store');
		expect(response.json()).toEqual({ variant: 'christmas' });
		expect((await server.inject('/api/config')).json()).toEqual({
			appearance: { theme: GameTheme.CHRISTMAS },
			activeEvents: getActiveGameEvents(),
			isEventLockActive: false
		});
	} finally {
		await server.close();
		vi.useRealTimers();
	}
});
