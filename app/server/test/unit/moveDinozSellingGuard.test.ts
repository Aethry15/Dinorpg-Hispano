import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moveDinozHandler } from '../../src/Dinoz/Service/moveDinoz.service.js';

const mocks = vi.hoisted(() => ({
	order: [] as string[],
	user: null as unknown,
	sideEffects: {
		updateDinoz: vi.fn(),
		updateMultipleDinoz: vi.fn(),
		fight: vi.fn(),
		movementListener: vi.fn(),
		log: vi.fn(),
		stat: vi.fn(),
		tutorialProgress: vi.fn(),
		tutorialMovement: vi.fn(),
		scenarioFight: vi.fn(),
		clanKeys: vi.fn()
	}
}));

vi.mock('../../src/utils/database/userGameplayLock.js', () => ({
	withUserGameplayLock: async (userId: string, callback: () => Promise<unknown>) => {
		mocks.order.push(`lock:${userId}`);
		return callback();
	}
}));
vi.mock('../../src/Dinoz/Controller/getDinozFight.controller.js', () => ({
	getDinozFightDataRequest: async () => {
		mocks.order.push('read-fresh-data');
		return mocks.user;
	}
}));
vi.mock('../../src/Dinoz/Controller/updateDinoz.controller.js', () => ({
	updateDinoz: mocks.sideEffects.updateDinoz,
	updateMultipleDinoz: mocks.sideEffects.updateMultipleDinoz
}));
vi.mock('../../src/Fight/Service/fight.service.js', () => ({ fightMonstersAtPlace: mocks.sideEffects.fight }));
vi.mock('../../src/Fight/Service/movementListener.service.js', () => ({
	movementListener: mocks.sideEffects.movementListener
}));
vi.mock('../../src/Gamelog/Controller/gamelog.controller.js', () => ({ safeCreateGameLog: mocks.sideEffects.log }));
vi.mock('../../src/Stats/stats.service.js', () => ({ incrementUserStat: mocks.sideEffects.stat }));
vi.mock('../../src/Tutorial/Controller/tutorial.controller.js', () => ({
	refreshTutorialProgress: mocks.sideEffects.tutorialProgress
}));
vi.mock('../../src/Tutorial/Controller/tutorial.movement.js', () => ({
	assertTutorialMovementAllowed: mocks.sideEffects.tutorialMovement
}));
vi.mock('../../src/Scenario/Service/scenarioMoveFight.service.js', () => ({
	processScenarioMoveFight: mocks.sideEffects.scenarioFight
}));
vi.mock('../../src/Clan/Service/completedClanActionKeys.service.js', () => ({
	getCompletedClanActionKeys: mocks.sideEffects.clanKeys
}));
vi.mock('../../src/prisma.js', () => ({
	prisma: {
		dinoz: { findMany: vi.fn().mockResolvedValue([{ id: 12, leaderId: null }]) },
		mtDungeonRun: { findMany: vi.fn().mockResolvedValue([]) }
	}
}));

const owner = 'owner-account';

function dinoz(overrides: Record<string, unknown> = {}) {
	return {
		id: 12,
		userId: owner,
		name: 'Listed',
		life: 80,
		maxLife: 100,
		state: null,
		placeId: PlaceEnum.PLACE_DU_MARCHE,
		leaderId: null,
		canRename: false,
		fight: true,
		concentration: null,
		...overrides
	};
}

function request(dinozId = 12, placeId = PlaceEnum.DINOVILLE) {
	return { body: { dinozId, placeId, autoReequip: false }, user: { id: owner }, log: { info: vi.fn() } } as never;
}

function expectNoSideEffect() {
	for (const effect of Object.values(mocks.sideEffects)) expect(effect).not.toHaveBeenCalled();
}

describe('a Dinoz put up for sale cannot move (330B)', () => {
	beforeEach(() => {
		mocks.order.length = 0;
	});

	it('330-a: rejects the move with invalidDinozState, after the lock and the fresh read, before any side effect', async () => {
		mocks.user = { id: owner, dinoz: [dinoz({ state: 'selling' })] };

		await expect(moveDinozHandler(request(), {} as never)).rejects.toThrow('invalidDinozState');

		expect(mocks.order).toEqual([`lock:${owner}`, 'read-fresh-data']);
		expectNoSideEffect();
	});

	it('330-b/c: a listed Dinoz heading to the Syphon or to a fight route triggers no life change, fight or event', async () => {
		mocks.user = { id: owner, dinoz: [dinoz({ state: 'selling', placeId: PlaceEnum.PLACE_DU_MARCHE })] };

		await expect(moveDinozHandler(request(12, PlaceEnum.APPROCHER_SYPHON), {} as never)).rejects.toThrow(
			'invalidDinozState'
		);

		expectNoSideEffect();
	});

	it('330-b2: a legacy listed leader with a follower releases nobody', async () => {
		mocks.user = {
			id: owner,
			dinoz: [dinoz({ state: 'selling' }), dinoz({ id: 13, leaderId: 12, name: 'Follower' })]
		};

		await expect(moveDinozHandler(request(), {} as never)).rejects.toThrow('invalidDinozState');

		expect(mocks.sideEffects.updateDinoz).not.toHaveBeenCalled();
	});

	it('330-h: keeps the clinic protection unchanged (409)', async () => {
		mocks.user = { id: owner, dinoz: [dinoz({ state: 'clinic' })] };

		await expect(moveDinozHandler(request(), {} as never)).rejects.toMatchObject({
			message: 'clinic.treatmentInProgress'
		});
		expectNoSideEffect();
	});

	it('330-d/g: an available Dinoz (or one whose sale has ended) passes the new check and reaches the usual rules', async () => {
		mocks.user = { id: owner, dinoz: [dinoz({ state: null, placeId: PlaceEnum.DINOVILLE })] };

		// Same place as the destination: the ordinary movement rules answer, not the selling guard.
		await expect(moveDinozHandler(request(12, PlaceEnum.DINOVILLE), {} as never)).rejects.toThrow('is already at');
	});
});
