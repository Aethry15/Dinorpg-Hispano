import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Ingredient } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { Monster } from '@dinorpg/core/models/monster/monsterList.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import {
	DEVOURER_PLACES,
	lockDevourerTerritoryTx,
	settleDevourerCutoff,
	settleDueDevourerCutoffs
} from '../../src/Devourer/devourerSettlement.js';
import { devourerMidnightResetJob } from '../../src/jobs/handlers/devourerMidnightReset.js';
import { prisma } from '../../src/prisma.js';
import { initialMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';
import buildServer from '../../src/server.js';
import { assertTestDatabase } from '../helpers/assert-test-database.js';
import { createAuthCookie } from '../helpers/auth.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const toggles = vi.hoisted(() => ({ island: false }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: config } = await original();
	return {
		default: {
			...config,
			world: {
				...config.world,
				get activeFeatures() {
					return toggles.island ? [...config.world.activeFeatures, 'monisl'] : config.world.activeFeatures;
				}
			}
		}
	};
});

const [east, north, west] = DEVOURER_PLACES as [PlaceEnum, PlaceEnum, PlaceEnum];
const day = new Date('2026-12-05T00:00:00Z');
const next = new Date('2026-12-06T00:00:00Z');
const midnight = day.toISOString();
const before = '2026-12-04T23:59:59.999999Z';
const after = '2026-12-05T00:00:00.000001Z';
const seed = Ingredient.GRAINE_DE_DEVOREUSE;
let server: FastifyInstance;

async function openServer() {
	server = await buildServer({ startBackgroundJobs: false });
	await server.ready();
}

beforeAll(async () => {
	await assertTestDatabase();
	await openServer();
	await prisma.$executeRaw`CREATE TABLE devourer_integration_clock (time TIMESTAMPTZ(6) NOT NULL)`;
	await prisma.$executeRaw`
		CREATE OR REPLACE FUNCTION devourer_utc_now() RETURNS TIMESTAMPTZ
		LANGUAGE SQL VOLATILE AS $$ SELECT time FROM devourer_integration_clock $$
	`;
});

beforeEach(async () => {
	await cleanDatabase();
	toggles.island = false;
	await prisma.$executeRaw`INSERT INTO devourer_integration_clock VALUES ('2026-12-04T10:00:00Z')`;
	await prisma.$executeRaw`
		INSERT INTO devourer_ownership_event ("placeId", "effectiveAt")
		SELECT place, devourer_utc_now() FROM (VALUES (62), (63), (64)) AS territory(place)
	`;
});

afterEach(() => vi.useRealTimers());
afterAll(async () => {
	await prisma.$executeRaw`
		CREATE OR REPLACE FUNCTION devourer_utc_now() RETURNS TIMESTAMPTZ
		LANGUAGE SQL VOLATILE AS $$ SELECT clock_timestamp() $$
	`;
	await prisma.$executeRaw`DROP TABLE devourer_integration_clock`;
	await server.close();
	await prisma.$disconnect();
});

async function clock(time: string) {
	await prisma.$executeRaw`UPDATE devourer_integration_clock SET time = ${time}::timestamptz`;
}
async function restart() {
	await server.close();
	await prisma.$disconnect();
	await openServer();
}
type User = Awaited<ReturnType<typeof createTestUser>>;
type Actor = { user: User; id: number };
const account = () => createTestUser({ withTutorial: false });
async function actor(placeId = east, user?: User, strong = false): Promise<Actor> {
	const owner = user ?? (await account());
	const dinoz = await createTestDinoz({
		userId: owner.id,
		placeId,
		canRename: false,
		...(strong
			? {
					level: 30,
					life: 100_000,
					maxLife: 100_000,
					nbrUpFire: 600,
					nbrUpWood: 600,
					nbrUpAir: 600,
					nbrUpLightning: 600,
					nbrUpWater: 600
				}
			: {})
	});
	return { user: owner, id: dinoz.id };
}
function route(a: Actor, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload']) {
	return server.inject({ method, url, payload, headers: { cookie: createAuthCookie(server, a.user) } });
}
function json<T = Record<string, unknown>>(response: Awaited<ReturnType<typeof route>>) {
	expect(response.statusCode, response.body).toBe(200);
	return response.json<T>();
}
const attack = (a: Actor) => route(a, 'POST', '/api/dinoz/' + a.id + '/devourer/attack');
const quit = (a: Actor) => route(a, 'POST', '/api/dinoz/' + a.id + '/devourer/stop');
const territory = (a: Actor, place: PlaceEnum) => route(a, 'GET', '/api/devourer/' + place);
const journal = (a: Actor, place: PlaceEnum) => route(a, 'GET', '/api/devourer/' + place + '/history');
const replay = (a: Actor, id: string) => route(a, 'GET', '/api/dojo/history/shared/' + id);
const balance = async (user: User) =>
	(
		await prisma.userIngredients.findUnique({
			where: { ingredientId_userId: { ingredientId: seed, userId: user.id } }
		})
	)?.quantity ?? 0;
const receipts = () =>
	prisma.$queryRaw<{ placeId: number; quantity: number; ownerId: string | null }[]>`
		SELECT settlement."placeId", settlement."quantity", ownership."ownerId"
		FROM "devourer_seed_settlement" AS settlement
		JOIN "devourer_ownership_event" AS ownership ON ownership."id" = settlement."ownershipId"
		WHERE settlement."cutoff" = ${midnight}::timestamptz
		ORDER BY settlement."placeId"
	`;

it.each(DEVOURER_PLACES)('DEV-N10 projects only the public owner and own attempts for territory %i', async place => {
	const owner = await actor(place);
	const other = await actor(place);
	const defender = await prisma.dinoz.findUniqueOrThrow({ where: { id: owner.id } });
	await prisma.user.update({ where: { id: other.user.id }, data: { devourerAttacksLeft: 2 } });
	expect(json(await territory(other, place))).toEqual({ ownerName: null, attacksLeft: 2 });

	expect(json(await attack(owner))).toEqual({ success: true, fight: null, victory: true });
	const publicView = await territory(other, place);
	expect(publicView.headers['cache-control']).toBe('private, no-store');
	expect(json(publicView)).toEqual({ ownerName: owner.user.name, attacksLeft: 2 });
	const ownView = await territory(owner, place);
	expect(ownView.headers['cache-control']).toBe('private, no-store');
	expect(json(ownView)).toEqual({
		ownerName: owner.user.name,
		attacksLeft: 3,
		myDefenders: [{ id: owner.id, name: defender.name, level: defender.level, display: defender.display }]
	});
	expect((await route(other, 'GET', '/api/dinoz/fiche/' + owner.id)).statusCode).toBe(400);
	expect((await server.inject({ method: 'GET', url: '/api/devourer/' + place })).statusCode).toBe(401);
	expect((await territory(other, PlaceEnum.DINOVILLE)).statusCode).toBe(400);

	json(await quit(owner));
	expect(json(await territory(owner, place))).toEqual({ ownerName: null, attacksLeft: 3 });
	expect(json(await territory(other, place))).toEqual({ ownerName: null, attacksLeft: 2 });
});

it('DEV-N10 filters a mismatched legacy defender from both the public and the private view', async () => {
	const owner = await actor(east);
	const outsider = await actor(east);
	json(await attack(owner));
	await prisma.devourerControl.update({
		where: { placeId: east },
		data: { dinozs: { connect: { id: outsider.id } } }
	});
	const ownView = json<{ myDefenders: { id: number }[] }>(await territory(owner, east));
	expect(ownView.myDefenders.map(dinoz => dinoz.id)).toEqual([owner.id]);
	expect(json(await territory(outsider, east))).toEqual({ ownerName: owner.user.name, attacksLeft: 3 });
});

it('DEV-N10 exposes the opponent only after a valid contest and confines the archived replay to participants and admins', async () => {
	toggles.island = true;
	const defender = await actor(east);
	const attacker = await actor(east, undefined, true);
	const outsider = await actor(east);
	const admin = await actor(east, await createTestUser({ role: 'ADMIN', withTutorial: false }));
	const moderator = await actor(east, await createTestUser({ role: 'MODERATOR', withTutorial: false }));
	const dinoz = await prisma.dinoz.findUniqueOrThrow({ where: { id: defender.id } });
	await prisma.dinozStatus.createMany({
		data: [attacker.id, defender.id].map(dinozId => ({ dinozId, statusId: DinozStatusId.CATCHING_GLOVE }))
	});
	await prisma.dinozCatch.createMany({
		data: [attacker.id, defender.id].map(dinozId => ({ dinozId, monsterId: Monster.GOUPIGNON, hp: 12 }))
	});
	json(await attack(defender));
	await prisma.dinoz.update({ where: { id: attacker.id }, data: { fight: false } });
	const invalid = await attack(attacker);
	expect(invalid.statusCode).toBe(400);
	expect(invalid.json()).not.toHaveProperty('fight');
	expect(invalid.body).not.toContain(dinoz.name);
	expect(await prisma.fightArchive.count()).toBe(0);
	expect(json(await territory(attacker, east))).toEqual({ ownerName: defender.user.name, attacksLeft: 3 });

	await prisma.dinoz.update({ where: { id: attacker.id }, data: { fight: true } });
	const contested = json<{ fight: FightResult; victory: boolean }>(await attack(attacker));
	expect(contested.victory).toBe(true);
	expect(contested.fight.fighters).toHaveLength(2);
	expect(contested.fight.fighters).toContainEqual(expect.objectContaining({ name: dinoz.name, attacker: false }));
	expect(contested.fight.history).not.toContainEqual(expect.objectContaining({ action: 'hypnotize' }));
	expect(await prisma.dinozCatch.findMany({ select: { monsterId: true, hp: true } })).toEqual([
		{ monsterId: Monster.GOUPIGNON, hp: 12 },
		{ monsterId: Monster.GOUPIGNON, hp: 12 }
	]);
	expect(json(await territory(defender, east))).toEqual({ ownerName: attacker.user.name, attacksLeft: 3 });
	expect(json(await territory(attacker, east))).toMatchObject({
		ownerName: attacker.user.name,
		attacksLeft: 2,
		myDefenders: [{ id: attacker.id }]
	});

	const attackerJournal = await journal(attacker, east);
	expect(attackerJournal.headers['cache-control']).toBe('private, no-store');
	const archiveId = json<{ fights: { id: string }[] }>(attackerJournal).fights[0]!.id;
	expect(archiveId).toEqual(expect.any(String));
	const publicJournal = json<{ total: number; fights: unknown[] }>(await journal(outsider, east));
	expect(publicJournal.total).toBe(1);
	expect(publicJournal.fights).toEqual([
		{
			createdDate: expect.any(String),
			result: true,
			leftUser: { id: attacker.user.id, name: attacker.user.name },
			rightUser: { id: defender.user.id, name: defender.user.name }
		}
	]);
	for (const permitted of [attacker, defender, admin]) {
		const response = await replay(permitted, archiveId);
		expect(response.headers['cache-control']).toBe('private, no-store');
		expect(json(response)).toMatchObject({
			fight: { fighters: expect.arrayContaining([expect.objectContaining({ name: dinoz.name })]) }
		});
	}
	for (const denied of [outsider, moderator]) {
		const response = await replay(denied, archiveId);
		expect(response.statusCode).toBe(400);
		expect(response.json()).not.toHaveProperty('fight');
		expect(response.body).not.toContain(dinoz.name);
	}
	const dojoArchive = await prisma.fightArchive.create({
		data: { userId: attacker.user.id, fighters: '[]', steps: '[]', seed: 'non-territorial', result: true }
	});
	expect(json(await replay(outsider, dojoArchive.id))).toMatchObject({ fight: { id: dojoArchive.id } });
});

it.each([1, 2, 3])(
	'credits three seeds per controlled territory for %i occupied territories, once only',
	async count => {
		const user = await account();
		for (const place of DEVOURER_PLACES.slice(0, count)) json(await attack(await actor(place, user)));
		expect(await balance(user)).toBe(0);
		await clock(midnight);
		await devourerMidnightResetJob();
		await prisma.user.update({ where: { id: user.id }, data: { devourerAttacksLeft: 2 } });
		await Promise.all([devourerMidnightResetJob(), devourerMidnightResetJob()]);
		expect(await balance(user)).toBe(3 * count);
		expect((await receipts()).map(row => row.quantity)).toEqual([0, 1, 2].map(index => (index < count ? 3 : 0)));
		expect(await prisma.user.findUnique({ where: { id: user.id } })).toMatchObject({ devourerAttacksLeft: 2 });
	}
);

it.each([before, midnight, after])('resolves a conquest ordered around the exact cutoff: %s', async time => {
	const a = await actor();
	await clock(time);
	json(await attack(a));
	await clock(after);
	const result = await settleDevourerCutoff(east, day);
	expect(result).toMatchObject({ kind: 'settled', quantity: time === before ? 3 : 0 });
	expect(await balance(a.user)).toBe(time === before ? 3 : 0);
});

it('recovers a delayed cutoff after restart and credits the prior legitimate holder, across multiple days', async () => {
	const first = await actor();
	const later = await actor();
	json(await attack(first));
	await restart();
	await clock(before);
	expect(await settleDevourerCutoff(east, day)).toEqual({ kind: 'unverified' });
	await clock(after);
	await restart();
	json(await quit(first));
	json(await attack(later));
	await clock(next.toISOString());
	await settleDueDevourerCutoffs();
	expect(await balance(first.user)).toBe(3);
	expect(await balance(later.user)).toBe(3);
	expect((await receipts())[0]).toMatchObject({ ownerId: first.user.id, quantity: 3 });
	expect(await prisma.devourerSeedSettlement.count()).toBe(6);
});

it('keeps each territory independent and can prove an empty territory at the cutoff', async () => {
	const a = await actor(east);
	const b = await actor(north);
	const c = await actor(west);
	json(await attack(a));
	json(await attack(b));
	json(await attack(c));
	json(await quit(b));
	await clock(after);
	await settleDueDevourerCutoffs();
	expect(await Promise.all([balance(a.user), balance(b.user), balance(c.user)])).toEqual([3, 0, 3]);
	expect((await receipts()).map(row => row.ownerId)).toEqual([a.user.id, null, c.user.id]);
});

it('serializes a real contest with the cutoff without using request arrival times', async () => {
	const first = await actor(east);
	const challenger = await actor(east, undefined, true);
	json(await attack(first));
	await clock(before);
	const hold = Promise.withResolvers<void>();
	const acquired = Promise.withResolvers<void>();
	const barrier = prisma.$transaction(
		async tx => {
			await lockDevourerTerritoryTx(tx, east);
			acquired.resolve();
			await hold.promise;
		},
		{ timeout: 15_000 }
	);
	await acquired.promise;
	const fighting = attack(challenger);
	let settling: ReturnType<typeof settleDevourerCutoff> | undefined;
	let leaving: ReturnType<typeof quit> | undefined;
	try {
		const deadline = Date.now() + 8_000;
		do {
			const [blocked] = await prisma.$queryRaw<{ pending: boolean }[]>`
				SELECT EXISTS (
					SELECT 1 FROM pg_locks WHERE locktype='advisory' AND classid=62064 AND objid=62 AND NOT granted
				) AS pending
			`;
			if (blocked?.pending) break;
			if (Date.now() >= deadline) throw Error('Contest did not acquire its expected place in the queue');
			await new Promise(resolve => setTimeout(resolve, 20));
		} while (true);
		await clock(midnight);
		settling = settleDevourerCutoff(east, day);
		leaving = quit(first);
	} finally {
		hold.resolve();
		await Promise.allSettled([barrier, fighting, settling, leaving]);
	}
	expect(json(await fighting)).toMatchObject({ victory: true, fight: expect.any(Object) });
	expect((await leaving)?.statusCode).toBeGreaterThanOrEqual(400);
	expect(await settling).toMatchObject({ kind: 'settled', quantity: 3 });
	expect(await balance(first.user)).toBe(3);
	expect(await balance(challenger.user)).toBe(0);
	expect(await prisma.devourerControl.findUnique({ where: { placeId: east } })).toMatchObject({
		userId: challenger.user.id
	});
});

it('rolls back inventory, notice and receipt together, then retries without duplicate credit', async () => {
	const a = await actor();
	json(await attack(a));
	await clock(after);
	await prisma.$executeRaw`ALTER TABLE devourer_seed_settlement ADD CONSTRAINT devourer_test_no_credit CHECK (quantity = 0)`;
	try {
		await expect(settleDevourerCutoff(east, day)).rejects.toThrow();
		expect(await balance(a.user)).toBe(0);
		expect(await receipts()).toEqual([]);
		expect(
			await prisma.notification.count({ where: { userId: a.user.id, type: NotificationType.DEVOURER_SEEDS_GATHERED } })
		).toBe(0);
	} finally {
		await prisma.$executeRaw`ALTER TABLE devourer_seed_settlement DROP CONSTRAINT devourer_test_no_credit`;
	}
	const results = await Promise.all([settleDevourerCutoff(east, day), settleDevourerCutoff(east, day)]);
	expect(results.map(r => r.kind).sort()).toEqual(['already-settled', 'settled']);
	expect(await balance(a.user)).toBe(3);
});

it.each([
	[false, 98, 100],
	[false, 100, 100],
	[true, 149, 150],
	[false, 108, 108]
] as const)(
	'keeps the legacy inventory cap and never reduces a previously held balance (%s, %i)',
	async (shopKeeper, quantity, expected) => {
		const a = await actor();
		json(await attack(a));
		await prisma.user.update({ where: { id: a.user.id }, data: { shopKeeper } });
		await prisma.userIngredients.create({ data: { userId: a.user.id, ingredientId: seed, quantity } });
		await clock(after);
		await settleDevourerCutoff(east, day);
		expect(await balance(a.user)).toBe(expected);
		expect((await receipts())[0]?.quantity).toBe(expected - quantity);
	}
);

it('leaves cutoffs without surviving historical provenance unpaid', async () => {
	const a = await actor();
	json(await attack(a));
	const unknown = new Date('2026-12-04T00:00:00Z');
	expect(await settleDevourerCutoff(east, unknown)).toEqual({ kind: 'unverified' });
	expect(await balance(a.user)).toBe(0);
	expect(await prisma.devourerSeedSettlement.count()).toBe(0);
});

it('I09: travels into Estepas, contests control, receives three seeds, sells one and delivers one to Antraxov', async () => {
	const user = await account();
	const defender = await actor(east);
	const explorer = await actor(PlaceEnum.PORTE_DE_SYLVENOIRE, user, true);
	const vendor = await actor(PlaceEnum.DINOVILLE, user);
	const envoy = await actor(PlaceEnum.PALAIX_D_ANTRAXOV, user);
	await prisma.dinozSkills.create({ data: { dinozId: explorer.id, skillId: Skill.BOULE_DE_FEU, state: true } });
	const enterSteppes = () =>
		route(explorer, 'PUT', '/api/dinoz/move', {
			dinozId: explorer.id,
			placeId: PlaceEnum.GO_TO_STEPPES,
			autoReequip: false
		});
	const blockedEntry = await enterSteppes();
	expect(blockedEntry.statusCode).toBe(400);
	expect(blockedEntry.json()).toMatchObject({ code: 'missingStatus' });
	expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: explorer.id } })).toMatchObject({
		placeId: PlaceEnum.PORTE_DE_SYLVENOIRE,
		fight: true
	});
	await prisma.dinozStatus.create({ data: { dinozId: explorer.id, statusId: DinozStatusId.SYLVENOIRE_KEY } });
	await prisma.secret.create({ data: { key: 'itinerant', value: String(PlaceEnum.DINOVILLE) } });
	await prisma.userScenario.create({
		data: { userId: user.id, scenarioKey: 'monisl', progression: 12, state: initialMonislScenarioState }
	});
	await prisma.dinozStatus.create({ data: { dinozId: envoy.id, statusId: DinozStatusId.MONISL } });
	json(await attack(defender));
	for (const placeId of [PlaceEnum.GO_TO_STEPPES, PlaceEnum.AVANT_POSTE_ROCKY, PlaceEnum.CITADELLE_DU_ROI, east]) {
		json(await route(explorer, 'PUT', '/api/dinoz/move', { dinozId: explorer.id, placeId, autoReequip: false }));
		expect(await prisma.dinoz.findUnique({ where: { id: explorer.id } })).toMatchObject({
			placeId: placeId === PlaceEnum.GO_TO_STEPPES ? PlaceEnum.FRONTIERE_CREPITANTE : placeId
		});
		// Replenish only the fixture travel action. Positions, ownership and fight outcomes use real routes.
		await prisma.dinoz.update({ where: { id: explorer.id }, data: { fight: true } });
	}
	expect(json(await attack(explorer))).toMatchObject({ victory: true, fight: expect.any(Object) });
	expect(
		await prisma.devourerControl.findUnique({ where: { placeId: east }, include: { dinozs: true } })
	).toMatchObject({
		userId: user.id,
		dinozs: [expect.objectContaining({ id: explorer.id })]
	});
	expect(await balance(user)).toBe(0);
	await clock(after);
	await devourerMidnightResetJob();
	expect(await balance(user)).toBe(3);
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
	const gold = () => prisma.userWallet.findUniqueOrThrow({ where: { userId_type: { userId: user.id, type: 'GOLD' } } });
	const initialWallet = await gold();
	expect(
		json(
			await route(vendor, 'PUT', '/api/shop/sellingredient/' + vendor.id, {
				ingredients: [{ itemId: seed, quantity: 1 }]
			})
		)
	).toMatchObject({ soldGold: 15_000 });
	expect((await gold()).amount).toBe(initialWallet.amount + 15_000);
	expect(await balance(user)).toBe(2);
	toggles.island = true;
	const root = '/api/dialog/monisl_antraxov_seed';
	let phase = json<DialogPhaseResponse>(await route(envoy, 'POST', root + '/start?dinozId=' + envoy.id));
	for (const linkId of ['ask', 'explain', 'euh', 'how', 'what', 'whatfor', 'where', 'ok', 'give']) {
		const link = phase.links.find(entry => entry.id === linkId);
		expect(link).toBeDefined();
		phase = json<DialogPhaseResponse>(
			await route(envoy, 'POST', root + '/links/' + linkId + '?dinozId=' + envoy.id, {
				phaseId: phase.phaseId,
				sequenceProof: link?.sequenceProof
			})
		);
	}
	expect(phase.phaseId).toBe('give');
	expect(await balance(user)).toBe(1);
	await devourerMidnightResetJob();
	expect(await balance(user)).toBe(1);
	expect(
		await prisma.userScenario.findUnique({ where: { scenarioKey_userId: { scenarioKey: 'monisl', userId: user.id } } })
	).toMatchObject({ progression: 13 });
});
