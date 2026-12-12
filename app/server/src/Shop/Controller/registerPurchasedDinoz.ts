import type { DinozRace } from '@dinorpg/core/models/dinoz/dinozRace.js';
import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { skillList } from '@dinorpg/core/models/skills/skillList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { DinozState, type Prisma } from '../../../../prisma/index.js';
import { getUserMaxDinoz } from '../../Dinoz/Controller/getActiveDinoz.js';
import { initializeDinoz } from '../../utils/dinoz/initializeDinoz.js';

export function getPurchaseSkillIds(raceId: number): number[] {
	return Object.values(skillList)
		.filter(skill => skill.isBaseSkill && skill.raceId?.some(id => id === raceId))
		.map(skill => skill.id);
}

export async function assertDinozShopCapacity(tx: Prisma.TransactionClient, userId: string): Promise<void> {
	const user = await tx.user.findUnique({
		where: {
			id: userId
		},
		select: {
			leader: true,
			messie: true
		}
	});
	if (!user) {
		throw new ExpectedError('userNotFound');
	}
	const activeDinozCount = await tx.dinoz.count({
		where: {
			userId,
			OR: [
				{
					state: null
				},
				{
					state: {
						not: {
							in: [DinozState.frozen, DinozState.sacrificed]
						}
					}
				}
			]
		}
	});
	const maxDinoz = getUserMaxDinoz(user);
	if (activeDinozCount >= maxDinoz) {
		throw new ExpectedError('tooManyActiveDinoz');
	}
}

export async function registerPurchasedDinoz(
	tx: Prisma.TransactionClient,
	userId: string,
	race: DinozRace,
	display: string,
	startingData?: Pick<
		Prisma.DinozCreateInput,
		'placeId' | 'level' | 'life' | 'maxLife' | 'nbrUpFire' | 'nbrUpWood' | 'nbrUpWater' | 'nbrUpLightning' | 'nbrUpAir'
	>,
	skillIds = getPurchaseSkillIds(race.raceId)
) {
	const dinozCreated = await tx.dinoz.create({
		data: { ...initializeDinoz(race, userId, display), ...startingData }
	});
	/*
	 * Initial race and training skills.
	 */
	if (skillIds.length > 0) {
		await tx.dinozSkills.createMany({
			data: skillIds.map(skillId => ({
				dinozId: dinozCreated.id,
				skillId
			}))
		});
	}
	/*
	 * GET_DINOZ tracking.
	 */
	await tx.userTracking.upsert({
		where: {
			stat_userId: {
				stat: StatTracking.GET_DINOZ,
				userId
			}
		},
		update: {
			quantity: {
				increment: 1
			}
		},
		create: {
			stat: StatTracking.GET_DINOZ,
			quantity: 1,
			userId
		}
	});
	/*
	 * Ranking.
	 *
	 * Increment both values atomically, then calculate
	 * average using the freshly updated row.
	 */
	const existingRanking = await tx.ranking.findUnique({
		where: {
			userId
		},
		select: {
			id: true
		}
	});
	if (!existingRanking) {
		throw new ExpectedError('User ranking not found');
	}
	const ranking = await tx.ranking.update({
		where: {
			userId
		},
		data: {
			dinozCount: {
				increment: 1
			},
			points: {
				increment: dinozCreated.level
			}
		},
		select: {
			id: true,
			dinozCount: true,
			points: true
		}
	});
	await tx.ranking.update({
		where: {
			id: ranking.id
		},
		data: {
			average: ranking.dinozCount > 0 ? Math.round(ranking.points / ranking.dinozCount) : 0
		}
	});
	return dinozCreated;
}
