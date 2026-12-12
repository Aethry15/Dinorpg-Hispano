import { prisma } from '../../prisma.js';

export async function getDinozToReincarnate(dinozId: number, db: Pick<typeof prisma, 'dinoz'> = prisma) {
	return await db.dinoz.findUnique({
		where: {
			id: dinozId
		},
		select: {
			userId: true,
			skills: {
				select: { skillId: true }
			},
			status: {
				select: { statusId: true }
			},
			items: {
				select: { itemId: true }
			},
			display: true,
			id: true,
			seed: true,
			raceId: true,
			life: true,
			level: true,
			experience: true,
			nbrUpAir: true,
			nbrUpFire: true,
			nbrUpLightning: true,
			nbrUpWater: true,
			nbrUpWood: true
		}
	});
}

export async function removeAllMissionsFromDinoz(dinozId: number, db: Pick<typeof prisma, 'dinozMissions'> = prisma) {
	await db.dinozMissions.deleteMany({
		where: { dinozId: dinozId }
	});
}
