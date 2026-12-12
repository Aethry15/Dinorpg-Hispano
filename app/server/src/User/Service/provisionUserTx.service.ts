import { INITIAL_DAILY_TICKETS } from '@dinorpg/core/models/game/gameConfig.js';
import { Item } from '@dinorpg/core/models/items/itemList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';

const verifiedAdmissionStarterPack = [
	{ itemId: Item.POTION_IRMA, quantity: 50 },
	{ itemId: Item.DAILY_TICKET, quantity: INITIAL_DAILY_TICKETS },
	{ itemId: Item.HOT_BREAD, quantity: 10 },
	{ itemId: Item.POTION_ANGEL, quantity: 10 },
	{ itemId: Item.MEAT_PIE, quantity: 10 },
	{ itemId: Item.CLOUD_BURGER, quantity: 10 }
];

export function initialWallets() {
	return [
		{ type: 'GOLD' as const, amount: gameConfig.general.initialMoney },
		{ type: 'TREASURE_TICKET' as const, amount: gameConfig.general.initialTreasureTicket }
	];
}

export async function grantStarterItemsTx(tx: Prisma.TransactionClient, userId: string, welcomePack: boolean) {
	const starterPack = welcomePack ? verifiedAdmissionStarterPack : gameConfig.general.starterPack;
	for (const starterItem of starterPack) {
		await addItemToInventory(userId, starterItem.itemId, starterItem.quantity, tx);
	}
}

type AccountProvisioning = {
	name: string;
	passwordHash: string;
	gameRulesVersion: string;
	welcomePack: boolean;
};

export async function provisionUserTx(
	tx: Prisma.TransactionClient,
	{ name, passwordHash, gameRulesVersion, welcomePack }: AccountProvisioning
) {
	const user = await tx.user
		.create({
			data: {
				name,
				password: passwordHash,
				gameRulesAcceptedVersion: gameRulesVersion,
				gameRulesAcceptedAt: new Date(),
				wallets: { create: initialWallets() }
			},
			select: {
				id: true,
				name: true,
				role: true,
				gameRulesAcceptedVersion: true
			}
		})
		.catch((error: unknown) => {
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
				throw new ExpectedError('User already exists with this name', { statusCode: 401 });
			}
			throw error;
		});
	await tx.ranking.create({ data: { userId: user.id } });
	await tx.userProfile.create({
		data: {
			userId: user.id,
			description: null,
			language: null,
			gender: null,
			age: null,
			avatar: null,
			avatarType: null
		}
	});
	await grantStarterItemsTx(tx, user.id, welcomePack);
	await tx.userScenario.create({
		data: { userId: user.id, scenarioKey: 'tutorial', progression: 0 }
	});
	return user;
}
