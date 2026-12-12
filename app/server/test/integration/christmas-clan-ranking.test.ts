import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { incrementUserEventProgression } from '../../src/Events/Service/eventTracking.service.js';
import { generateMonsterList } from '../../src/Fight/Service/fight.service.js';
import { getActiveGameEvents } from '../../src/GameEvent/Service/gameEvent.service.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestUser } from '../helpers/factories/user.factory.js';
import { createFixturePlayerSession } from '../helpers/player-session.js';

let server: FastifyInstance;
beforeAll(async () => {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
});
beforeEach(cleanDatabase);
afterAll(async () => server.close());

describe('Christmas encounters and clan names', () => {
	it('keeps the same seeded encounters before and after 100 daily kills', async () => {
		const user = await createTestUser();
		const placeId = PlaceEnum.DINOVILLE;
		const team = [{ id: 1, level: 5, placeId, userId: user.id }];
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
		const random = vi.spyOn(Math, 'random');
		try {
			const draw = async (daily: number) => {
				const eventId = GameEvent.CHRISTMAS;
				const key = { userId: user.id, edition: 2026, eventId };
				await prisma.userEventTracking.upsert({
					where: { eventId_edition_userId: key },
					create: { ...key, total: daily, daily },
					update: { total: daily, daily }
				});
				let seed = 125;
				random.mockImplementation(() => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
				const sample = [];
				for (let i = 0; i < 36; i++) {
					const monsters = await generateMonsterList(team, placeId);
					sample.push(monsters.map(m => m.id));
				}
				return sample;
			};
			const start = await draw(0);
			expect(start.flat().some(id => id.includes('PIGLOU'))).toBe(true);
			expect(start.flat().some(id => !id.includes('PIGLOU'))).toBe(true);
			for (const count of [99, 100, 101, 200, 10000]) expect(await draw(count)).toEqual(start);
			expect(getActiveGameEvents()[0]).toMatchObject({ event: GameEvent.CHRISTMAS });
			expect(getActiveGameEvents()[0]?.softCap).toBeUndefined();
			expect(getActiveGameEvents(new Date('2026-12-26T12:00:00Z')).some(e => e.event === GameEvent.CHRISTMAS)).toBe(
				false
			);
		} finally {
			random.mockRestore();
			vi.useRealTimers();
		}
	});
	it('reflects renames in live rankings without changing scores, history or access rights', async () => {
		const user = await createTestUser();
		const other = await createTestUser();
		const clan = await prisma.clan.create({
			data: { name: 'Primer Nombre', leaderId: user.id, langs: ['ES'], treasureValue: 77 }
		});
		await prisma.clanMember.create({ data: { userId: user.id, clanId: clan.id } });
		await prisma.user.update({ where: { id: user.id }, data: { clanId: clan.id } });
		await prisma.ranking.update({ where: { userId: user.id }, data: { points: 345 } });
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
		const cookie = await createFixturePlayerSession(user.id);
		const unauthorized = await createFixturePlayerSession(other.id);
		const rename = (token: string, name: string) =>
			server.inject({
				method: 'PUT',
				url: `/api/clan/${clan.id}/edit/name`,
				headers: { cookie: token },
				payload: { name }
			});
		const list = async (path: string) => {
			const r = await server.inject({ method: 'GET', url: '/api/ranking/' + path, headers: { cookie } });
			expect(r.statusCode, r.body).toBe(200);
			return r.json();
		};
		try {
			for (const edition of [2025, 2026])
				await incrementUserEventProgression(user.id, GameEvent.CHRISTMAS, 121, edition);
			expect((await list('clan/clanScore/1'))[0].clan.name).toBe('Primer Nombre');
			expect((await rename(unauthorized, 'Prohibido')).statusCode).toBe(400);
			for (const name of ['Nuevo Nombre', 'Cambio Final']) {
				const result = await rename(cookie, name);
				expect(result.statusCode, result.body).toBe(200);
				expect((await list('clan/clanScore/1'))[0]).toMatchObject({ clan: { id: clan.id, name }, totalPoints: 345 });
				expect((await list('clan/clanTreasure/1'))[0].clan).toMatchObject({ id: clan.id, name, treasureValue: 77 });
				expect((await list('event/players/CHRISTMAS/1')).ranking[0].clanName).toBe(name);
				expect((await list('event/clans/CHRISTMAS/1')).ranking[0]).toMatchObject({
					clanName: name,
					totalKills: 121,
					clanId: clan.id
				});
				expect((await list('event/clans/CHRISTMAS/1?edition=2025')).ranking[0].clanName).toBe('Primer Nombre');
			}
			await prisma.clanEventTracking.create({
				data: { eventId: GameEvent.CHRISTMAS, edition: 2026, clanId: 99999, clanName: 'Disuelto', total: 2 }
			});
			expect((await list('event/clans/CHRISTMAS/1')).ranking[1].clanName).toBe('Disuelto');
		} finally {
			vi.useRealTimers();
		}
	});
});
