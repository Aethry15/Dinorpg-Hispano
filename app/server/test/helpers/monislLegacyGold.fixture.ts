import { readMonislGoldDefinition } from '../../src/Dungeon/Service/monislDungeonGold.service.js';
import { MtDungeonArchive } from '../../src/Dungeon/Service/mtDungeonArchive.service.js';
import { prisma } from '../../src/prisma.js';

const archive = new MtDungeonArchive();

export function createLegacyMonislGoldReserve(userId: string, dungeonId: string) {
	const { deposits, previous } = readMonislGoldDefinition(dungeonId, archive);
	if (!previous) throw new Error('Missing historical gold definition: ' + dungeonId);
	const totalGold = previous.max;
	const weightSum = deposits.reduce((sum, deposit) => sum + deposit.weight, 0);
	let remaining = totalGold;
	return prisma.monislDungeonGoldReserve.create({
		data: {
			userId,
			dungeonId,
			totalGold,
			algorithmVersion: 1,
			definitionHash: previous.definitionHash,
			createdAt: new Date('2026-12-04T12:00:00.123Z'),
			deposits: {
				create: deposits.map(({ weight, ...identity }, index) => {
					const last = index === deposits.length - 1;
					const amount = last ? remaining : Math.floor((totalGold * weight) / weightSum);
					remaining -= amount;
					return { ...identity, amount, claimedAt: last ? new Date('2026-12-04T13:00:00.456Z') : null };
				})
			}
		}
	});
}
