import { ItemType } from '@dinorpg/core/models/enums/ItemType.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome, type FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Prisma } from '../../../../prisma/index.js';
import { canReadDevourerReplay } from '../../Devourer/devourerReplayAccess.js';
import { DEVOURER_PLACES, lockDevourerTerritoryTx } from '../../Devourer/devourerSettlement.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { calculateFightBetweenPlayers } from '../../Fight/Service/fight.service.js';
import { dischargeDinozScale } from '../../Inventory/Controller/dischargeDinozScale.controller.js';
import { removeItemFromDinoz } from '../../Inventory/Controller/removeItemFromDinoz.controller.js';
import { newNotif } from '../../Notification/Service/notification.service.js';
import { prisma } from '../../prisma.js';
import { useStoredAction } from '../Controller/updateDinoz.controller.js';
import { lockUserGameplayTransaction, withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { isAlive } from '../../utils/dinoz/dinozFiche.mapper.js';
import { STANDARD_PVP_RULES } from '../../utils/fight/fight.mapper.js';

type DevourerParams = {
	id: string;
};

export async function devourerAttackHandler(req: FastifyRequest<{ Params: DevourerParams }>, reply: FastifyReply) {
	const dinozId = Number(req.params.id);
	const userId = req.user.id;
	for (let attempt = 0; attempt < 3; attempt++) {
		const location = await prisma.dinoz.findFirst({
			where: { id: dinozId, userId },
			select: { placeId: true }
		});
		if (!location) throw new ExpectedError('dinozNotFound', { params: { dinozId } });
		if (!DEVOURER_PLACES.includes(location.placeId)) throw new ExpectedError('Not on a Devourer place');
		const placeId = location.placeId;
		const expectedControl = await prisma.devourerControl.findUnique({ where: { placeId }, select: { userId: true } });
		const result = await prisma.$transaction(
			async tx => {
				const accounts = [...new Set(expectedControl ? [userId, expectedControl.userId] : [userId])].sort();
				for (const account of accounts) await lockUserGameplayTransaction(tx, account);
				await lockDevourerTerritoryTx(tx, placeId);
				const control = await tx.devourerControl.findUnique({ where: { placeId }, select: { userId: true } });
				if (control?.userId !== expectedControl?.userId) return null;
				return performDevourerAttack(tx, userId, dinozId, placeId);
			},
			{ maxWait: 5_000, timeout: 30_000 }
		);
		if (result) return reply.send(result);
	}
	throw new ExpectedError('Devourer control changed. Retry the attack.', { statusCode: 409 });
}

async function performDevourerAttack(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number,
	placeId: PlaceEnum
) {
	const user = await tx.user.findUnique({ where: { id: userId } });
	if (!user) {
		throw new ExpectedError('userNotFound', {
			params: {
				userId
			}
		});
	}
	const team = await tx.dinoz.findMany({
		where: { userId, OR: [{ id: dinozId }, { leaderId: dinozId }] },
		include: { items: true, skills: { where: { state: { equals: true } } }, status: true, catches: true, user: true }
	});
	const leader = team.find(d => d.id === dinozId);
	if (!leader) {
		throw new ExpectedError('dinozNotFound', {
			params: {
				dinozId
			}
		});
	}
	await assertNoActiveMtDungeon(userId, [dinozId], tx);
	if (leader.leaderId) throw new ExpectedError('Only leaders can attack');
	if (leader.placeId !== placeId) throw new ExpectedError('Not on a Devourer place');
	// Verify everyone is alive and available
	for (const d of team) {
		if (!isAlive(d)) throw new ExpectedError('Dead dinoz in team');
		if (d.state !== null) throw new ExpectedError('Dinoz is busy');
		if (d.placeId !== leader.placeId) throw new ExpectedError('Dinoz not on same place');
	}
	// Verify team has action
	for (const d of team) {
		if (!d.fight) throw new ExpectedError('Dinoz does not have an action available');
	}
	// Fetch current control
	const currentControl = await tx.devourerControl.findUnique({
		where: { placeId },
		include: {
			dinozs: {
				include: {
					items: true,
					skills: { where: { state: { equals: true } } },
					status: true,
					catches: true,
					user: true
				}
			}
		}
	});
	if (currentControl && currentControl.dinozs.length > 0) {
		if (user.devourerAttacksLeft <= 0) {
			throw new ExpectedError('No more attacks left');
		}
		// Remove an attack point
		await tx.user.update({ where: { id: userId }, data: { devourerAttacksLeft: { decrement: 1 } } });
	}
	// Consume fight action
	for (const d of team) {
		await tx.dinoz.update({
			where: { id: d.id },
			data: { fight: false }
		});
	}
	if (!currentControl || currentControl.dinozs.length === 0) {
		// Take control directly
		await tx.devourerControl.upsert({
			where: { placeId },
			create: { placeId, userId, dinozs: { connect: team.map(d => ({ id: d.id })) } },
			update: { userId, dinozs: { set: team.map(d => ({ id: d.id })) } }
		});
		return { success: true, fight: null, victory: true };
	}
	// Opponent exists, trigger Hardcore PvP fight!
	if (currentControl.userId !== userId) {
		await newNotif(currentControl.userId, NotificationType.DEVOURER_ATTACKED, JSON.stringify({ placeId }), tx);
	}
	const attackers = team;
	const defenders = currentControl.dinozs.filter(d => d.life > 0);
	if (defenders.length === 0) {
		await tx.devourerControl.update({
			where: { placeId },
			data: { userId, dinozs: { set: team.map(d => ({ id: d.id })) } }
		});
		await tx.user.update({ where: { id: user.id }, data: { devourerAttacksLeft: { decrement: 1 } } });
		return { success: true, fight: null, victory: true };
	}
	const fightResult = calculateFightBetweenPlayers(
		STANDARD_PVP_RULES,
		attackers,
		user.cooker,
		defenders,
		defenders[0]?.user?.cooker ?? false,
		placeId
	);
	const victory = fightResult.outcome === FightOutcome.AttackerWin;
	// Apply Hardcore HP loss
	// Attackers HP loss
	for (const fighter of fightResult.attackers) {
		if (fighter.hpLost > 0) {
			await tx.dinoz.update({
				where: { id: fighter.dinozId },
				data: { life: { decrement: fighter.hpLost } }
			});
		}
	}
	// Defenders HP loss
	for (const fighter of fightResult.defenders) {
		if (fighter.hpLost > 0) {
			await tx.dinoz.update({
				where: { id: fighter.dinozId },
				data: { life: { decrement: fighter.hpLost } }
			});
		}
	}
	await useStoredAction(
		team.map(d => d.id),
		tx
	);
	// Consume used items
	for (const fighter of [...fightResult.attackers, ...fightResult.defenders]) {
		for (const itemUsed of fighter.itemsUsed) {
			const itemRef = itemList[itemUsed];
			// Remove only classic items
			if (itemRef.itemType === ItemType.CLASSIC) {
				await removeItemFromDinoz(fighter.dinozId, itemUsed, tx);
			}
			if (itemUsed === Item.SCALE && fighter.dinozId) {
				await dischargeDinozScale(fighter.dinozId, tx);
			}
		}
	}

	const clientFightResult: FightResult = {
		fighters: fightResult.fighters,
		goldEarned: 0,
		xpEarned: 0,
		levelUp: false,
		totalHpLost: fightResult.attackers.reduce((acc, f) => acc + f.hpLost, 0),
		result: victory,
		history: fightResult.steps,
		hpLost: fightResult.attackers.map(f => ({ id: f.dinozId, hpLost: f.hpLost })),
		itemsUsed: fightResult.attackers.map(f => ({ id: f.dinozId, itemsUsed: f.itemsUsed })),
		place: placeId,
		endText: victory ? { type: 'message', text: 'scenarios.devourer.texts.tower_won' } : undefined
	};

	// Save fight to archive
	await tx.fightArchive.create({
		data: {
			fighters: JSON.stringify(
				fightResult.fighters.map(f => ({
					id: f.id,
					type: f.type,
					name: f.name,
					display: f.display,
					attacker: f.attacker,
					maxHp: f.maxHp,
					startingHp: f.startingHp,
					energy: f.energy,
					maxEnergy: f.maxEnergy,
					energyRecovery: f.energyRecovery,
					dark: f.dark,
					size: f.size,
					entrance: f.entrance
				}))
			),
			steps: JSON.stringify(fightResult.steps),
			seed: fightResult.seed,
			result: victory,
			user: { connect: { id: userId } },
			leftUser: { connect: { id: userId } },
			...(currentControl ? { rightUser: { connect: { id: currentControl.userId } } } : {}),
			devourerPlaceId: placeId
		}
	});

	// The ownership write is the last decision under the territory lock.
	if (victory) {
		await tx.devourerControl.update({
			where: { placeId },
			data: { userId, dinozs: { set: team.map(d => ({ id: d.id })) } }
		});
	} else if (
		!fightResult.defenders.some(f => {
			const dinoz = defenders.find(d => d.id === f.dinozId);
			return dinoz && dinoz.life - f.hpLost > 0;
		})
	) {
		await tx.devourerControl.delete({ where: { placeId } });
	}

	return { success: true, fight: clientFightResult, victory };
}

export async function devourerDefendStopHandler(req: FastifyRequest<{ Params: DevourerParams }>, reply: FastifyReply) {
	const dinozId = Number(req.params.id);
	const userId = req.user.id;
	await withUserGameplayTransaction(userId, async tx => {
		const dinoz = await tx.dinoz.findUnique({ where: { id: dinozId } });
		if (!dinoz || dinoz.userId !== userId) {
			throw new ExpectedError('dinozNotFound', {
				params: {
					dinozId
				}
			});
		}
		if (dinoz.leaderId) throw new ExpectedError('Only leaders can stop defend');
		const placeId = dinoz.placeId;
		if (!DEVOURER_PLACES.includes(placeId)) throw new ExpectedError('Not on a Devourer place');
		await lockDevourerTerritoryTx(tx, placeId);
		const currentControl = await tx.devourerControl.findUnique({ where: { placeId } });
		if (!currentControl || currentControl.userId !== userId) {
			throw new ExpectedError('You do not control this devourer');
		}
		await tx.devourerControl.delete({ where: { placeId } });
	});
	return reply.send({ success: true });
}

export async function devourerGetTerritoryHandler(
	req: FastifyRequest<{ Params: { placeId: string } }>,
	reply: FastifyReply
) {
	const placeId = Number(req.params.placeId);
	if (!DEVOURER_PLACES.includes(placeId)) throw new ExpectedError('Not on a Devourer place');
	const viewerId = req.user.id;

	const [currentControl, user] = await prisma.$transaction(
		[
			prisma.devourerControl.findUnique({
				where: { placeId },
				select: {
					userId: true,
					user: { select: { name: true } },
					dinozs: {
						where: { userId: viewerId, life: { gt: 0 } },
						select: { id: true, name: true, level: true, display: true }
					}
				}
			}),
			prisma.user.findUnique({
				where: { id: viewerId },
				select: { devourerAttacksLeft: true }
			})
		],
		{ isolationLevel: 'RepeatableRead' }
	);

	return reply.header('Cache-Control', 'private, no-store').send({
		ownerName: currentControl?.user.name ?? null,
		attacksLeft: user?.devourerAttacksLeft ?? 0,
		...(currentControl?.userId === viewerId ? { myDefenders: currentControl.dinozs } : {})
	});
}

export async function devourerGetHistoryHandler(
	req: FastifyRequest<{ Params: { placeId: string }; Querystring: { page?: string } }>,
	reply: FastifyReply
) {
	const placeId = Number(req.params.placeId);
	const page = Number(req.query.page || 1);
	if (!DEVOURER_PLACES.includes(placeId)) throw new ExpectedError('Not on a Devourer place');

	const total = await prisma.fightArchive.count({ where: { devourerPlaceId: placeId } });
	const archive = await prisma.fightArchive.findMany({
		take: 10,
		skip: 10 * page - 10,
		where: { devourerPlaceId: placeId },
		select: {
			id: true,
			userId: true,
			leftUserId: true,
			rightUserId: true,
			createdDate: true,
			result: true,
			leftUser: { select: { id: true, name: true } },
			rightUser: { select: { id: true, name: true } }
		},
		orderBy: { createdDate: 'desc' }
	});

	return reply.header('Cache-Control', 'private, no-store').send({
		fights: archive.map(fight => ({
			createdDate: fight.createdDate,
			result: fight.result,
			leftUser: fight.leftUser,
			rightUser: fight.rightUser,
			...(canReadDevourerReplay(req.user, fight) ? { id: fight.id } : {})
		})),
		total
	});
}
