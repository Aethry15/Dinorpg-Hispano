import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { MissionDefinition } from '@dinorpg/core/models/missions/mission.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import { getMissionDefinitionByKey } from '../../src/Mission/Controller/mission.registry.js';
import {
	getPmiMissionAccountOverview,
	getPmiMissionOverview
} from '../../src/Mission/Service/pmiMissionOverview.service.js';
import { getPmiMissionRewards } from '../../src/Mission/Service/pmiMissionRewards.service.js';
import { initialMonislScenarioState } from '../../src/Scenario/Service/monislScenarioState.service.js';

const config = vi.hoisted(() => ({ activeFeatures: [] as string[] }));
vi.mock(import('../../src/config/game.config.js'), async original => {
	const { default: originalConfig } = await original();
	return {
		default: {
			...originalConfig,
			world: {
				...originalConfig.world,
				get activeFeatures() {
					return config.activeFeatures;
				}
			}
		}
	};
});
vi.mock(import('../../src/prisma.js'), () => ({ prisma: {} as typeof import('../../src/prisma.js').prisma }));

const userId = 'pmi-user';
const dates = { startedAt: new Date('2026-12-01T12:00:00Z'), updatedAt: new Date('2026-12-02T12:00:00Z') };
const completed = (missionKey: string) => ({ ...dates, missionKey, progression: 10, isCompleted: true });
const current = (missionKey: string) => ({ ...dates, missionKey, progression: 1, isCompleted: false });

function dinoz(id: number, missions: ReturnType<typeof completed>[] = []) {
	return {
		id,
		userId,
		name: `Dinoz ${id}`,
		display: '0123456789012345',
		state: null as null | 'frozen',
		placeId: PlaceEnum.DINOVILLE,
		level: 25,
		life: 80,
		maxLife: 100,
		status: [] as { statusId: number }[],
		skills: [],
		items: [],
		missions
	};
}

function readers(owned: ReturnType<typeof dinoz>[], ownsPmi = true) {
	const whereMatch = (where: { userId: string; id?: number }) =>
		owned.filter(entry => entry.userId === where.userId && (where.id === undefined || entry.id === where.id));
	const queries = {
		userRewards: {
			findUnique: vi.fn().mockResolvedValue(ownsPmi ? { id: 1 } : null),
			findMany: vi.fn().mockResolvedValue([])
		},
		dinoz: {
			findFirst: vi.fn(({ where }) => Promise.resolve(whereMatch(where)[0] ?? null)),
			findMany: vi.fn(({ where }) => Promise.resolve(whereMatch(where)))
		},
		user: {
			findUnique: vi.fn().mockResolvedValue({ id: userId, role: 'User', profile: { language: 'es' }, wallets: [] })
		},
		userScenario: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
		userItems: { findMany: vi.fn().mockResolvedValue([]) },
		userIngredients: { findMany: vi.fn().mockResolvedValue([]) },
		userTracking: { findMany: vi.fn().mockResolvedValue([]) },
		userTag: { findMany: vi.fn().mockResolvedValue([]) },
		userEventTracking: { findUnique: vi.fn().mockResolvedValue(null) },
		clanMember: { findUnique: vi.fn().mockResolvedValue(null) },
		gameLog: { findMany: vi.fn().mockResolvedValue([]) }
	};
	return { queries, tx: queries as unknown as Prisma.TransactionClient };
}

const names = (groups: Awaited<ReturnType<typeof getPmiMissionOverview>>) =>
	groups.flatMap(group => group.missions).map(mission => mission.key);

beforeEach(() => {
	config.activeFeatures = [];
});

describe('PMI mission visibility and query shape', () => {
	it('denies both views before querying any Dinoz when the user does not have PMI', async () => {
		const { tx, queries } = readers([dinoz(1)], false);
		await expect(getPmiMissionAccountOverview(tx, userId)).rejects.toMatchObject({ statusCode: 403 });
		await expect(getPmiMissionOverview(tx, { userId, dinozId: 1 })).rejects.toMatchObject({ statusCode: 403 });
		expect(queries.dinoz.findMany).not.toHaveBeenCalled();
		expect(queries.dinoz.findFirst).not.toHaveBeenCalled();
	});

	it('uses current ownership, includes frozen Dinoz and counts exactly the detail rows', async () => {
		const active = dinoz(1, [completed('rodriz'), current('rodlif')]);
		const frozen = { ...dinoz(2, [completed('mcapt1'), current('mcapt2')]), state: 'frozen' as const };
		const foreign = { ...dinoz(3, [completed('rodriz')]), userId: 'another-user' };
		const { tx } = readers([active, frozen, foreign]);
		const global = await getPmiMissionAccountOverview(tx, userId);
		expect(global.dinoz.map(({ id, frozen }) => ({ id, frozen }))).toEqual([
			{ id: 1, frozen: false },
			{ id: 2, frozen: true }
		]);
		for (const { id, counts } of global.dinoz) {
			const detail = (await getPmiMissionOverview(tx, { userId, dinozId: id })).flatMap(group => group.missions);
			expect(counts).toEqual({
				completed: detail.filter(mission => mission.status === 'COMPLETED').length,
				inProgress: detail.filter(mission => mission.status === 'IN_PROGRESS').length,
				available: detail.filter(mission => mission.status === 'AVAILABLE').length,
				total: detail.length
			});
		}
		expect(global.counts.completed).toBe(2);
		expect(global.counts.total).toBe(global.dinoz.reduce((total, { counts }) => total + counts.total, 0));
		await expect(getPmiMissionOverview(tx, { userId, dinozId: foreign.id })).rejects.toMatchObject({ statusCode: 403 });
	});

	it('returns an empty authorized overview if the account owns no Dinoz', async () => {
		const { tx, queries } = readers([]);
		await expect(getPmiMissionAccountOverview(tx, userId)).resolves.toEqual({
			counts: { completed: 0, inProgress: 0, available: 0, total: 0 },
			dinoz: []
		});
		expect(queries.user.findUnique).not.toHaveBeenCalled();
	});

	it('reveals only completed Pepper history while MONISL is disabled and hides an unavailable clinic', async () => {
		const { tx, queries } = readers([dinoz(1, [completed('mcapt1'), current('mcapt2'), completed('ingr1')])]);
		const detail = await getPmiMissionOverview(tx, { userId, dinozId: 1 });
		expect(detail.find(group => group.group === 'capture')?.missions).toEqual([
			expect.objectContaining({
				key: 'mcapt1',
				status: 'COMPLETED',
				rewards: { nominal: [{ type: 'XP', value: 40 }], received: null }
			})
		]);
		expect(detail.find(group => group.group === 'infirmiere')).toBeUndefined();
		expect(names(detail)).not.toContain('mcapt5');
		expect(queries.userScenario.findUnique).not.toHaveBeenCalled();
	});

	it('keeps Pepper presentation, individual access, and stage 18 gates while MONISL is enabled', async () => {
		config.activeFeatures = ['monisl'];
		const missions = ['mcapt1', 'mcapt2', 'mcapt3', 'mcapt4'].map(completed);
		const trained = { ...dinoz(1, missions), status: [{ statusId: DinozStatusId.MONISL }] };
		const unintroduced = { ...dinoz(2), status: [{ statusId: DinozStatusId.MONISL }] };
		const { tx, queries } = readers([trained, unintroduced]);
		queries.userScenario.findUnique.mockResolvedValue({ progression: 17, state: initialMonislScenarioState });
		expect(names(await getPmiMissionOverview(tx, { userId, dinozId: 1 }))).not.toContain('mcapt5');
		expect(names(await getPmiMissionOverview(tx, { userId, dinozId: 2 }))).not.toContain('mcapt1');
		queries.userScenario.findUnique.mockResolvedValue({ progression: 18, state: initialMonislScenarioState });
		expect(names(await getPmiMissionOverview(tx, { userId, dinozId: 1 }))).toContain('mcapt5');
	});

	it.each([1, 10, 25, 50])(
		'reads shared data a fixed number of times for %s Dinoz and skips reward logs in the global view',
		async count => {
			const { tx, queries } = readers(
				Array.from({ length: count }, (_, index) => dinoz(index + 1, [completed('rodriz')]))
			);
			const result = await getPmiMissionAccountOverview(tx, userId);
			expect(result.dinoz).toHaveLength(count);
			expect(result.counts.completed).toBe(count);
			expect(queries.user.findUnique).toHaveBeenCalledTimes(1);
			expect(queries.dinoz.findMany).toHaveBeenCalledTimes(2);
			expect(queries.dinoz.findFirst).not.toHaveBeenCalled();
			expect(queries.gameLog.findMany).not.toHaveBeenCalled();
		}
	);
});

describe('PMI mission reward evidence', () => {
	const definition = getMissionDefinitionByKey('rodriz');
	const summary = { userId, xp: 0, gold: 4_321, items: [], ingredients: [], collections: [], effects: [] };
	const metadata = { missionKey: definition.key, group: definition.group, rewards: summary };
	const evidence = { createdAt: new Date('2026-12-02T12:00:05Z'), metadata };

	it('projects actual historical amounts separately from the present nominal rewards', () => {
		expect(getPmiMissionRewards(definition, [evidence], dates, userId)).toEqual({
			nominal: [
				{ type: 'GOLD', value: 5_000 },
				{ type: 'ITEM', itemKey: 'amnesic_rice', quantity: 1 }
			],
			received: [{ type: 'GOLD', value: 4_321 }]
		});
	});

	it('declines missing, partial, ancient, ambiguous or different-recipient summaries', () => {
		for (const logs of [
			[],
			[{ ...evidence, metadata: definition.rewards }],
			[{ ...evidence, metadata: { ...metadata, rewards: { ...summary, effects: undefined } } }],
			[{ ...evidence, metadata: { ...metadata, rewards: { ...summary, gold: '-100' } } }],
			[{ ...evidence, metadata: { ...metadata, rewards: { ...summary, userId: 'old-owner' } } }],
			[{ ...evidence, createdAt: dates.startedAt }],
			[evidence, evidence]
		]) {
			expect(
				getPmiMissionRewards(definition, logs as Parameters<typeof getPmiMissionRewards>[1], dates, userId).received
			).toBeNull();
		}
	});

	it('keeps hidden effects out of both projections even when a matching log exists', () => {
		const hidden: MissionDefinition = {
			...definition,
			rewards: [{ type: 'EFFECT', effectKey: 'sphere', hiden: true }]
		};
		const projected = getPmiMissionRewards(
			hidden,
			[
				{
					...evidence,
					metadata: {
						...metadata,
						rewards: {
							...summary,
							gold: 0,
							effects: [{ effectKey: 'sphere', statusId: DinozStatusId.SPHERE, action: 'add' }]
						}
					}
				}
			],
			dates,
			userId
		);
		expect(projected).toEqual({ nominal: [], received: [] });
	});
});
