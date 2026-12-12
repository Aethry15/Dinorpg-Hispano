import { randomInt } from 'node:crypto';

import { raceList } from '@dinorpg/core/models/dinoz/raceList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { RaceEnum } from '@dinorpg/core/models/enums/Race.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import type { DemonShopInventory } from '@dinorpg/core/models/shop/demonShop.js';
import { uSkillsToPlayerFieldMap } from '@dinorpg/core/models/skills/skillList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { type Dinoz, GameLogType, type Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { addMultipleUnlockableSkills } from '../../Dinoz/Controller/addMultipleSkill.controller.js';
import { safeCreateGameLog } from '../../Gamelog/Controller/gamelog.controller.js';
import { discoverUserSkillsTx } from '../../Skill/Controller/discoveredUserSkills.controller.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { generateDinozDisplay } from '../../utils/dinoz/displayDinoz.js';
import { assertDinozShopCapacity, registerPurchasedDinoz } from '../Controller/registerPurchasedDinoz.js';
import { createDemonStartingProfile } from './demonStartingProfile.js';

const dailyOfferCount = 6;
const shopPlace = PlaceEnum.CIMETIERE;

export function canAccessDemonShop(
	dinoz: Pick<Dinoz, 'placeId' | 'state'>,
	rewards: readonly { rewardId: number }[]
): boolean {
	return (
		gameConfig.world.activeFeatures.includes('katatombs') &&
		gameConfig.world.activeFeatures.includes('demonShop') &&
		dinoz.placeId === shopPlace &&
		dinoz.state === null &&
		rewards.some(reward => reward.rewardId === Reward.DEMON)
	);
}

async function assertAccess(tx: Prisma.TransactionClient, userId: string, dinozId: number): Promise<void> {
	const dinoz = await tx.dinoz.findFirst({
		where: { id: dinozId, userId, life: { gt: 0 } },
		select: { placeId: true, state: true, leaderId: true }
	});
	const reward = await tx.userRewards.findUnique({
		where: { rewardId_userId: { rewardId: Reward.DEMON, userId } },
		select: { rewardId: true }
	});
	if (!dinoz || !reward || !canAccessDemonShop(dinoz, [reward])) {
		throw new ExpectedError('demonShop.unavailable', { statusCode: 403 });
	}
	const run = await tx.mtDungeonRun.findFirst({
		where: { userId, leaderDinozId: dinoz.leaderId ?? dinozId },
		select: { id: true }
	});
	if (run) throw new ExpectedError('demonShop.unavailable', { statusCode: 403 });
}

async function currentUtcDay(tx: Prisma.TransactionClient) {
	const [clock] = await tx.$queryRaw<{ day: string }[]>`
		SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
	`;
	return { label: clock.day, date: new Date(clock.day + 'T00:00:00.000Z') };
}

async function countTickets(tx: Prisma.TransactionClient, userId: string) {
	const tickets = await tx.userItems.findUnique({
		where: { itemId_userId: { userId, itemId: Item.DEMON_TICKET } },
		select: { quantity: true }
	});
	return tickets?.quantity ?? 0;
}

export async function getDemonShop(userId: string, dinozId: number): Promise<DemonShopInventory> {
	return withUserGameplayTransaction(userId, async tx => {
		await assertAccess(tx, userId, dinozId);
		const profiles = await tx.demonShopProfile.findMany({ where: { enabled: true }, orderBy: { raceId: 'asc' } });
		const profilesByRaceId = new Map(profiles.map(profile => [profile.raceId, profile]));
		if (profiles.length === 0) throw new ExpectedError('demonShop.unavailable', { statusCode: 403 });
		const { label, date } = await currentUtcDay(tx);
		const where = { userId, day: date };
		const findOffers = () => tx.demonShopOffer.findMany({ where, orderBy: { slot: 'asc' } });
		let offers = await findOffers();
		if (offers.length === 0) {
			const dailyProfiles = [...profiles];
			while (dailyProfiles.length < dailyOfferCount) dailyProfiles.push(profiles[randomInt(profiles.length)]);
			for (let index = dailyProfiles.length - 1; index > 0; index--) {
				const other = randomInt(index + 1);
				[dailyProfiles[index], dailyProfiles[other]] = [dailyProfiles[other], dailyProfiles[index]];
			}
			await tx.demonShopOffer.createMany({
				data: dailyProfiles.slice(0, dailyOfferCount).map(({ raceId, price }, slot) => ({
					...where,
					slot,
					raceId,
					display: generateDinozDisplay(raceList[raceId as RaceEnum], '0', '0', '0'),
					price
				}))
			});
			offers = await findOffers();
		}
		const invokedIds = offers.flatMap(offer => offer.invokedDinozId === null ? [] : [offer.invokedDinozId]);
		const dinoz = await tx.dinoz.findMany({
			where: { userId, id: { in: invokedIds } },
			select: {
				id: true,
				level: true,
				nbrUpFire: true,
				nbrUpWood: true,
				nbrUpWater: true,
				nbrUpLightning: true,
				nbrUpAir: true,
				skills: { select: { skillId: true }, orderBy: { id: 'asc' } }
			}
		});
		const invokedDinoz = new Map(dinoz.map(row => [row.id, row]));
		return {
			day: label,
			tickets: await countTickets(tx, userId),
			offers: offers.flatMap(({ id, raceId, display, price, invokedDinozId }) => {
				const definition = profilesByRaceId.get(raceId);
				if (!definition) return [];
				const purchased = invokedDinozId === null ? undefined : invokedDinoz.get(invokedDinozId);
				const { stats, skillIds } = purchased
					? { stats: purchased, skillIds: purchased.skills.map(skill => skill.skillId) }
					: createDemonStartingProfile(definition, display);
				return [{
					id,
					raceId,
					display,
					price,
					invoked: invokedDinozId !== null,
					level: stats.level,
					elements: {
						fire: stats.nbrUpFire,
						wood: stats.nbrUpWood,
						water: stats.nbrUpWater,
						lightning: stats.nbrUpLightning,
						air: stats.nbrUpAir
					},
					skillIds: invokedDinozId === null || purchased ? skillIds : []
				}];
			})
		};
	});
}

export async function invokeDemon(userId: string, dinozId: number, offerId: number) {
	const result = await withUserGameplayTransaction(userId, async tx => {
		await assertAccess(tx, userId, dinozId);
		const { date } = await currentUtcDay(tx);
		const offer = await tx.demonShopOffer.findFirst({ where: { id: offerId, userId } });
		if (!offer) throw new ExpectedError('demonShop.offerExpired', { statusCode: 404 });
		if (offer.invokedDinozId !== null) return { dinozId: offer.invokedDinozId, created: null };
		if (offer.day.getTime() !== date.getTime()) {
			throw new ExpectedError('demonShop.offerExpired', { statusCode: 409 });
		}
		const definition = await tx.demonShopProfile.findUnique({
			where: { raceId: offer.raceId, enabled: true }
		});
		if (!definition) throw new ExpectedError('demonShop.offerExpired', { statusCode: 404 });
		await assertDinozShopCapacity(tx, userId);
		const debit = await tx.userItems.updateMany({
			where: { userId, itemId: Item.DEMON_TICKET, quantity: { gte: offer.price } },
			data: { quantity: { decrement: offer.price } }
		});
		if (debit.count !== 1) throw new ExpectedError('demonShop.insufficientTickets');

		const race = raceList[offer.raceId as RaceEnum];
		const profile = createDemonStartingProfile(definition, offer.display);
		const created = await registerPurchasedDinoz(
			tx, userId, race, offer.display, { ...profile.stats, placeId: shopPlace }, profile.skillIds
		);
		if (profile.unlockableSkillIds.length) {
			await addMultipleUnlockableSkills(
				profile.unlockableSkillIds.map(skillId => ({ skillId, dinozId: created.id })), tx
			);
		}
		const accountSkills = Object.fromEntries(profile.learnedSkillIds.flatMap(skillId => {
			const field = uSkillsToPlayerFieldMap.get(skillId);
			return field ? [[field, true]] : [];
		}));
		if (Object.keys(accountSkills).length) await tx.user.update({ where: { id: userId }, data: accountSkills });
		await discoverUserSkillsTx(tx, { userId, skillIds: profile.learnedSkillIds });
		await tx.demonShopOffer.update({ where: { id: offer.id }, data: { invokedDinozId: created.id } });
		return { dinozId: created.id, created };
	});
	if (result.created) {
		const dinoz = result.created;
		safeCreateGameLog({
			type: GameLogType.CreateDinoz,
			userId,
			dinozId: dinoz.id,
			dinozNameSnapshot: dinoz.name,
			metadata: { raceId: dinoz.raceId, display: dinoz.display, level: dinoz.level }
		});
	}
	return { dinozId: result.dinozId };
}
