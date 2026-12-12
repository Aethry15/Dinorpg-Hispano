import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

type FicheClient = Pick<Prisma.TransactionClient, 'user'>;

export async function getDinozFicheRequest(dinozId: number, userId: string, client: FicheClient = prisma) {
	const user = await client.user.findUnique({
		where: { id: userId },
		select: {
			id: true,
			monislDungeonCompletions: { select: { dungeonId: true } },
			wallets: {
				where: { type: 'GOLD' },
				select: { amount: true }
			},
			engineer: true,
			items: {
				select: { itemId: true, quantity: true }
			},
			leader: true,
			messie: true,
			rewards: { select: { rewardId: true } },
			ranking: { select: { dinozCount: true, points: true } },
			scenarios: { select: { scenarioKey: true, progression: true, tracking: true, updatedAt: true } },
			ingredients: { select: { ingredientId: true, quantity: true } },
			dinoz: {
				select: {
					id: true,
					display: true,
					clanEggRank: true,
					life: true,
					maxLife: true,
					experience: true,
					nbrUpAir: true,
					nbrUpFire: true,
					nbrUpLightning: true,
					nbrUpWater: true,
					nbrUpWood: true,
					name: true,
					level: true,
					placeId: true,
					raceId: true,
					leaderId: true,
					state: true,
					stateTimer: true,
					fight: true,
					gather: true,
					remaining: true,
					order: true,
					canRename: true,
					items: { select: { itemId: true, equippedAt: true } },
					status: { select: { statusId: true } },
					catches: { select: { id: true, monsterId: true, hp: true }, orderBy: { id: 'asc' } },
					missions: true,
					skills: { select: { skillId: true, state: true } },
					followers: { select: { id: true, fight: true, remaining: true, gather: true, name: true } },
					//concentration: true,
					TournamentTeam: { select: { tournamentId: true } }
					//build: true
				},
				where: {
					OR: [{ id: dinozId }, { leaderId: dinozId }]
				}
			}
		}
	});

	return user;
}

export async function getDinozFicheLiteRequest(dinozId: number) {
	const dinoz = await prisma.dinoz.findUnique({
		where: { id: dinozId },
		select: {
			id: true,
			life: true,
			experience: true,
			name: true,
			followers: true,
			placeId: true,
			user: {
				select: {
					id: true
					//quests: { select: { questId: true, progression: true } }
				}
			}
		}
	});

	return dinoz;
}
