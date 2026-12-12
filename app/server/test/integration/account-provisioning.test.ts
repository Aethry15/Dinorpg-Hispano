import { randomUUID } from 'node:crypto';

import { GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import bcrypt from 'bcrypt';
import { describe, expect, it } from 'vitest';

import gameConfig from '../../src/config/game.config.js';
import { prisma } from '../../src/prisma.js';
import { provisionUserTx } from '../../src/User/Service/provisionUserTx.service.js';

async function fixture() {
	return {
		name: 'QA' + randomUUID().slice(0, 12),
		passwordHash: await bcrypt.hash('synthetic-password', 4),
		gameRulesVersion: GAME_RULES_VERSION
	};
}

async function readAccount(name: string) {
	return prisma.user.findUniqueOrThrow({
		where: { name },
		include: { wallets: true, ranking: true, profile: true, items: true, scenarios: true, dinoz: true }
	});
}

describe('transactional account provisioning', () => {
	it('provisions the original starting resources and preserves a preexisting account', async () => {
		const original = await fixture();
		await prisma.$transaction(tx => provisionUserTx(tx, original));
		const originalBefore = await readAccount(original.name);
		const input = await fixture();
		const user = await prisma.$transaction(tx => provisionUserTx(tx, input));
		const saved = await readAccount(input.name);

		expect(saved.id).toBe(user.id);
		expect(saved.role).toBe('PLAYER');
		expect(saved.password).toBe(input.passwordHash);
		expect(saved.gameRulesAcceptedVersion).toBe(GAME_RULES_VERSION);
		expect(saved.gameRulesAcceptedAt).toBeInstanceOf(Date);
		expect(saved.profile?.userId).toBe(saved.id);
		expect(saved.ranking?.userId).toBe(saved.id);
		expect(saved.wallets).toHaveLength(2);
		expect(saved.wallets).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 'GOLD', amount: gameConfig.general.initialMoney }),
				expect.objectContaining({ type: 'TREASURE_TICKET', amount: gameConfig.general.initialTreasureTicket })
			])
		);
		const items = new Map<number, number>();
		for (const item of gameConfig.general.starterPack) {
			items.set(item.itemId, (items.get(item.itemId) ?? 0) + item.quantity);
		}
		expect(new Map(saved.items.map(item => [item.itemId, item.quantity]))).toEqual(items);
		expect(saved.scenarios).toEqual([expect.objectContaining({ scenarioKey: 'tutorial', progression: 0 })]);
		expect(saved.dinoz).toEqual([]);
		expect(await readAccount(original.name)).toEqual(originalBefore);
	});

	it('rolls back the account and all started resources when creating its tutorial fails', async () => {
		const input = await fixture();
		let id: string | undefined;
		await expect(
			prisma.$transaction(tx =>
				provisionUserTx(
					{
						...tx,
						userScenario: {
							...tx.userScenario,
							create: async () => {
								id = (await tx.user.findUniqueOrThrow({ where: { name: input.name } })).id;
								throw new Error('Synthetic failure before tutorial creation');
							}
						}
					},
					input
				)
			)
		).rejects.toThrow('Synthetic failure before tutorial creation');
		expect(id).toBeDefined();
		expect(await prisma.user.count({ where: { name: input.name } })).toBe(0);
		expect(await prisma.userWallet.count({ where: { userId: id! } })).toBe(0);
		expect(await prisma.ranking.count({ where: { userId: id! } })).toBe(0);
		expect(await prisma.userProfile.count({ where: { userId: id! } })).toBe(0);
		expect(await prisma.userItems.count({ where: { userId: id! } })).toBe(0);
	});

	it('keeps exactly one complete account when two transactions claim the same name', async () => {
		const input = await fixture();
		const results = await Promise.allSettled([
			prisma.$transaction(tx => provisionUserTx(tx, input)),
			prisma.$transaction(tx => provisionUserTx(tx, input))
		]);
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
		expect(results.find(result => result.status === 'rejected')).toMatchObject({
			reason: { message: 'User already exists with this name' }
		});
		expect(await prisma.user.count({ where: { name: input.name } })).toBe(1);
		const saved = await readAccount(input.name);
		expect(saved.wallets).toHaveLength(2);
		expect(saved.profile).not.toBeNull();
		expect(saved.ranking).not.toBeNull();
		expect(saved.scenarios).toHaveLength(1);
	});
});
