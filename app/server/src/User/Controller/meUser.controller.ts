import { StatTracking } from '@dinorpg/core/models/enums/StatsTracking.js';
import { GameEvent } from '@dinorpg/core/models/game/gameEvents.js';
import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { getMaxXp, orderDinozList } from '@dinorpg/core/utils/dinozUtils.js';
import { FastifyReply, FastifyRequest } from 'fastify';

import { GameLogType } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { getUserMaxDinoz } from '../../Dinoz/Controller/getActiveDinoz.js';
import { claimPendingDojoPrizes } from '../../Dojo/Service/pendingDojoPrize.service.js';
import { claimAnniversaryCandles } from '../../Events/Service/anniversaryCandles.service.js';
import { claimChristmasDailyTicket } from '../../Events/Service/christmasDailyTicket.service.js';
import { getEventEdition } from '../../Events/Service/eventTracking.service.js';
import { getActiveGameEvents } from '../../GameEvent/Service/gameEvent.service.js';
import { safeCreateGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { prisma } from '../../prisma.js';
import { incrementUserStat } from '../../Stats/stats.service.js';
import { isSameDay } from '../../utils/dateHelpers.js';
import { calculatePlayerCompletion } from '../../utils/user/calculatePlayerCompletion.js';
import { claimDailyTicket } from '../Service/dailyTicket.service.js';

export async function meUser(req: FastifyRequest, reply: FastifyReply, _officialClock = false) {
	try {
		const userId = req.user.id;
		if (!userId) return reply.code(401).send({ message: 'Authentication required' });
		let connectedAt = new Date();
		const shouldLogPlayerConnection = await prisma.$transaction(async tx => {
			// Serialize the date check, inventory increment and lastLogin write for this account.
			await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
			const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
			connectedAt = clock.at;
			const user = await tx.user.findUnique({
				where: { id: userId },
				select: {
					lastLogin: true,
					matelasseur: true,
					dinoz: {
						select: {
							id: true,
							life: true,
							maxLife: true,
							remaining: true,
							items: { select: { itemId: true } },
							skills: { select: { skillId: true, state: true } },
							followers: { select: { id: true } }
						}
					}
				}
			});
			if (!user) {
				return false;
			}
			await claimDailyTicket(tx, userId, connectedAt);
			await claimChristmasDailyTicket(tx, userId, connectedAt);
			await claimAnniversaryCandles(tx, userId, connectedAt, true);
			await claimPendingDojoPrizes(tx, userId);
			const isFirstLoginToday = connectedAt >= user.lastLogin && !isSameDay(connectedAt, user.lastLogin);
			if (!isFirstLoginToday) {
				return false;
			}
			// Update completion
			const completion = await calculatePlayerCompletion(userId, tx);
			await tx.ranking.upsert({
				where: { userId },
				update: { completion },
				create: { userId, completion }
			});
			// Update stat
			await incrementUserStat(StatTracking.P_DAYS, userId, 1, tx);
			// Give firecrackers during the Bastille Day event (14 Juillet)
			const isBastilleDayActive = getActiveGameEvents(connectedAt).some(
				event => event.event === GameEvent.BASTILLE_DAY
			);
			if (isBastilleDayActive) {
				const edition = getEventEdition(connectedAt);
				const tracking = await tx.userEventTracking.findUnique({
					where: {
						eventId_edition_userId: {
							eventId: GameEvent.BASTILLE_DAY,
							edition,
							userId
						}
					}
				});
				const isFirstLogin = !tracking;
				const firecrackersToGive = isFirstLogin ? 6 : 2;

				await tx.userEventTracking.upsert({
					where: {
						eventId_edition_userId: {
							eventId: GameEvent.BASTILLE_DAY,
							edition,
							userId
						}
					},
					create: {
						eventId: GameEvent.BASTILLE_DAY,
						edition,
						userId,
						daily: firecrackersToGive,
						total: firecrackersToGive
					},
					update: {
						daily: firecrackersToGive,
						total: { increment: firecrackersToGive }
					}
				});

				await tx.userItems.upsert({
					where: {
						itemId_userId: {
							userId,
							itemId: Item.FIRE_CRACKER
						}
					},
					create: {
						userId,
						itemId: Item.FIRE_CRACKER,
						quantity: firecrackersToGive
					},
					update: {
						quantity: { increment: firecrackersToGive }
					}
				});

				await tx.notification.create({
					data: {
						userId,
						type: NotificationType.BASTILLE_DAY_REWARD,
						content: [
							{
								rewardType: 'item',
								value: Item.FIRE_CRACKER,
								quantity: firecrackersToGive
							}
						]
					}
				});
			}
			// Tik bracelet regen (& alive)
			const dinozWithTikBracelet = user.dinoz.filter(
				d => d.life > 0 && d.items.some(i => i.itemId === Item.TIK_BRACELET)
			);
			for (const d of dinozWithTikBracelet) {
				const newHp = Math.min(d.life + 10, d.maxLife);
				await tx.dinoz.update({
					where: { id: d.id },
					data: { life: newHp }
				});
			}
			// Reset remaining for each dinoz
			for (const d of user.dinoz) {
				let remaining = 3;
				if (user.matelasseur) remaining++;
				await tx.dinoz.update({
					where: { id: d.id },
					data: { remaining }
				});
			}
			await tx.user.update({
				where: { id: userId },
				data: { lastLogin: connectedAt }
			});
			return true;
		});
		const user = await prisma.user.findUnique({
			where: { id: userId },
			select: {
				id: true,
				name: true,
				role: true,
				clanId: true,
				dojo: {
					select: {
						id: true
					}
				},
				priest: true,
				shopKeeper: true,
				leader: true,
				messie: true,
				dinoz: {
					select: {
						id: true,
						leaderId: true,
						display: true,
						name: true,
						life: true,
						maxLife: true,
						experience: true,
						placeId: true,
						level: true,
						order: true,
						raceId: true,
						state: true,
						missions: true,
						nbrUpFire: true,
						nbrUpWood: true,
						nbrUpWater: true,
						nbrUpLightning: true,
						nbrUpAir: true,
						remaining: true,
						fight: true,
						gather: true,
						items: { select: { itemId: true } },
						status: { select: { statusId: true } },
						skills: { select: { skillId: true, state: true } },
						followers: { select: { id: true, fight: true, remaining: true, gather: true, name: true } }
					}
				},
				wallets: {
					where: { type: { in: ['GOLD', 'TREASURE_TICKET'] } },
					select: { type: true, amount: true }
				},
				rewards: true,
				discoveredSkills: true,
				keepSeedReincarnationCount: true,
				classicReincarnationCount: true,
				gameRulesAcceptedVersion: true,
				gameRulesAcceptedAt: true
			}
		});
		if (!user) {
			throw new ExpectedError('userNotFound', {
				statusCode: 404,
				params: {
					userId
				}
			});
		}
		if (shouldLogPlayerConnection) {
			void safeCreateGameLog(
				{
					type: GameLogType.PlayerConnected,
					userId: user.id,
					userNameSnapshot: user.name,
					metadata: {
						ip: req.ip,
						userAgent: req.headers['user-agent'] ?? null,
						deviceId: (req as FastifyRequest & { deviceId?: string }).deviceId ?? null,
						connectedAt: connectedAt.toISOString()
					}
				},
				req.log
			);
		}
		const gold = user.wallets.find(w => w.type === 'GOLD')?.amount ?? 0;
		const treasureTicket = user.wallets.find(w => w.type === 'TREASURE_TICKET')?.amount ?? 0;
		const maxDinoz = getUserMaxDinoz({
			leader: user.leader,
			messie: user.messie
		});
		return reply.send({
			id: user.id,
			name: user.name,
			role: req.user.role,
			clanId: user.clanId,
			dojoId: user.dojo?.id ?? null,
			gold,
			treasureTicket,
			maxDinoz,
			priest: user.priest,
			shopKeeper: user.shopKeeper,
			dinoz: orderDinozList(
				user.dinoz.map(dinoz => ({
					...dinoz,
					maxExperience: getMaxXp(dinoz)
				}))
			),
			rewards: user.rewards.map(reward => reward.rewardId),
			discoveredSkills: user.discoveredSkills,
			keepSeedReincarnationCount: user.keepSeedReincarnationCount,
			classicReincarnationCount: user.classicReincarnationCount,
			maxKeepSeedReincarnations: gameConfig.dinoz.maxKeepSeedReincarnations,
			gameRules: {
				currentVersion: GAME_RULES_VERSION,
				acceptedVersion: user.gameRulesAcceptedVersion,
				acceptedAt: user.gameRulesAcceptedAt?.toISOString() ?? null,
				required: user.gameRulesAcceptedVersion !== GAME_RULES_VERSION
			}
		});
	} catch (err) {
		req.log.error(err);
		return reply.code(500).send({ message: 'Internal Server Error' });
	}
}
