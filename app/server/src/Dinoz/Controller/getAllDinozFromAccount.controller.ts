import { prisma } from '../../prisma.js';

export async function getAllDinozFromAccount(userId: string, db: Pick<typeof prisma, 'dinoz'> = prisma) {
	const dinozList = await db.dinoz.findMany({
		where: {
			userId
		},
		select: {
			id: true,
			leaderId: true,
			name: true,
			state: true,
			level: true,
			placeId: true,
			canRename: true,
			life: true,
			maxLife: true,
			experience: true,
			nbrUpFire: true,
			nbrUpWood: true,
			nbrUpWater: true,
			nbrUpLightning: true,
			nbrUpAir: true,
			status: true,
			skills: true,
			unlockableSkills: true
		}
	});

	return dinozList;
}
