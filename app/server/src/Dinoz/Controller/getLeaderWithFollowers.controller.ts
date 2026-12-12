import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

type LeaderLookupClient = Pick<Prisma.TransactionClient, 'dinoz'>;

export async function getLeaderWithFollowers(dinozId: number, client: LeaderLookupClient = prisma) {
	return await client.dinoz.findFirst({
		where: { followers: { some: { id: dinozId } } },
		select: {
			id: true,
			userId: true,
			placeId: true,
			life: true,
			state: true,
			leaderId: true,
			followers: {
				select: {
					id: true,
					userId: true,
					placeId: true,
					leaderId: true,
					life: true,
					state: true,
					skills: true,
					items: true,
					raceId: true
				}
			},
			skills: true,
			items: true,
			raceId: true
		}
	});
}
