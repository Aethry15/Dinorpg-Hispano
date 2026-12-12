import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { beforeEach, expect, it } from 'vitest';

import { GameLogType } from '../../../prisma/index.js';
import { getDinozFightDataRequest } from '../../src/Dinoz/Controller/getDinozFight.controller.js';
import { calculateFightVsMonsters, rewardFightVsMonstersTx } from '../../src/Fight/Service/fight.service.js';
import { prisma } from '../../src/prisma.js';
import { withUserGameplayTransaction } from '../../src/utils/database/userGameplayLock.js';
import { cleanDatabase } from '../helpers/database.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser } from '../helpers/factories/user.factory.js';

const catalog = { ...monsterList, ...bossList };
const place = PlaceEnum.RUINES_DE_CUSCOUZ;

beforeEach(async () => {
	await cleanDatabase();
});

it.each([
	{ species: Monster.MOUKTIZ, base: 17, xp: [15, 7] },
	{ species: Monster.FRUTOX_DEFENDER, base: 17, xp: [15, 9] },
	{ species: Monster.VEGETOX_GUARD, base: 17, xp: [15, 9] },
	{ species: Monster.MANTOOZE, base: 18, xp: [15, 18] },
	{ species: Monster.FRUKOPTER, base: 18, xp: [15, 18] },
	{ species: Monster.DEMYOM_2, base: 13, xp: [11, 13] },
	{ species: Monster.DEMYOM, base: 20, xp: [17, 19] },
	{ species: Monster.DEMYOM_RUINS, base: 20, xp: [17, 19] },
	{ species: Boss.GROTOX, base: 30, xp: [25, 29] },
	{ species: Boss.DEMYOM_DEFENDER, base: 130, xp: [109, 126] }
])('settles $species at base XP $base for a mixed-level team', async ({ species, base, xp }) => {
	const user = await createTestUser({ withTutorial: false });
	// Strong fixtures make the seeded motor victory independent of balance estimates.
	const stats = { userId: user.id, placeId: place, life: 2_000, maxLife: 2_000, nbrUpFire: 100, canRename: false };
	const leader = await createTestDinoz({ ...stats, level: 20, experience: 23 });
	const follower = await createTestDinoz({ ...stats, level: 25, experience: 41 });
	await prisma.dinoz.update({ where: { id: follower.id }, data: { leaderId: leader.id } });
	await prisma.dinozSkills.create({ data: { dinozId: leader.id, skillId: Skill.INTELLIGENCE } });
	const monster = catalog[species];
	expect(monster.xp).toBe(base);

	const result = await withUserGameplayTransaction(user.id, async tx => {
		const context = await getDinozFightDataRequest(leader.id, user.id, tx);
		if (!context) throw new Error('Missing mixed-level XP fixture');
		const roster = [monster];
		const fight = calculateFightVsMonsters(context.dinoz, context, place, roster, 'eco-xp-03:' + species);
		expect(fight.outcome).toBe(FightOutcome.AttackerWin);
		return rewardFightVsMonstersTx(tx, context.dinoz, roster, fight, place, context, {
			disableGoldReward: true,
			disableMonsterHuntReward: true
		});
	});
	expect(result).toMatchObject({ xpEarned: xp[0]! + xp[1]!, levelUp: false, goldEarned: 0 });
	const fighters = [leader, follower];
	const saved = await prisma.dinoz.findMany({
		where: { id: { in: fighters.map(member => member.id) } },
		select: { id: true, experience: true },
		orderBy: { id: 'asc' }
	});
	expect(saved).toEqual(fighters.map((member, i) => ({ id: member.id, experience: member.experience + xp[i]! })));
	const logs = await prisma.gameLog.findMany({
		where: { userId: user.id, type: GameLogType.XPEarned },
		select: { dinozId: true, values: true, metadata: true },
		orderBy: { dinozId: 'asc' }
	});
	expect(logs).toEqual(
		fighters.map((member, i) => ({
			dinozId: member.id,
			values: [String(xp[i])],
			metadata: {
				source: 'fight',
				level: member.level,
				previousExperience: member.experience,
				newExperience: member.experience + xp[i]!,
				levelup: false
			}
		}))
	);
});
