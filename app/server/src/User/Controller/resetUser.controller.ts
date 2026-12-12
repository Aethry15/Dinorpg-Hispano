import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { ACCESS_TOKEN_COOKIE, authCookieBaseOptions } from '../../config/cookie.js';
import { assertNoDemyomCurseTx } from '../../Dinoz/demyomCurseRestriction.js';
import {
	assertNoPendingMarketPurchaseForResetTx,
	cleanMarketForAccountDeletionTx,
	getMarketAccountCleanupSnapshot,
	lockMarketAccountCleanupTx
} from '../../Market/Helpers/cleanMarketForAccountDeletion.helper.js';
import { prisma } from '../../prisma.js';
import { grantStarterItemsTx, initialWallets } from '../Service/provisionUserTx.service.js';

export async function resetUser(req: FastifyRequest<{ Body: { password: string } }>, reply: FastifyReply) {
	const userId = req.user.id;
	const password = req.body?.password;

	if (!password) {
		throw new ExpectedError('invalidConfirmation');
	}
	const credential = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, password: true } });
	if (!credential) throw new ExpectedError('userNotFound');
	if (!(await bcrypt.compare(password, credential.password))) throw new ExpectedError('invalidConfirmation');

	const provisionalMarketOffers = await getMarketAccountCleanupSnapshot(userId);
	await prisma.$transaction(
		async tx => {
			const marketOffers = await lockMarketAccountCleanupTx(tx, userId, provisionalMarketOffers);
			await assertNoDemyomCurseTx(tx, userId, 'reset');
			const credentialStillCurrent = await tx.user.updateMany({
				where: { id: userId, password: credential.password },
				data: { password: credential.password }
			});
			if (credentialStillCurrent.count !== 1) throw new ExpectedError('invalidConfirmation');
			const user = await tx.user.findUnique({
				where: { id: userId },
				include: { ClanMember: true, leaderOf: true }
			});

			if (!user) {
				throw new ExpectedError('userNotFound');
			}

			assertNoPendingMarketPurchaseForResetTx(userId, marketOffers, new Date());

			if (user.ClanMember || user.leaderOf) {
				throw new ExpectedError('userInClan');
			}

			// 1. Nettoyer le marché
			await cleanMarketForAccountDeletionTx(tx, userId, marketOffers, 'reset');

			// 2. Supprimer manuellement l'inventaire complet, les dinoz, la boutique, etc.
			// Attention : L'ordre est important si certaines contraintes existent.
			await tx.dinoz.deleteMany({ where: { userId } });
			await tx.userItems.deleteMany({ where: { userId } });
			await tx.userIngredients.deleteMany({ where: { userId } });
			await tx.userGather.deleteMany({ where: { userId } });
			await tx.userRewards.deleteMany({ where: { userId, rewardId: { not: Reward.FOUNDER_GEM } } });
			await tx.userScenario.deleteMany({ where: { userId } });
			await tx.userTracking.deleteMany({ where: { userId } });
			await tx.userDinozShop.deleteMany({ where: { userId } });
			await tx.clanJoinRequest.deleteMany({ where: { userId } });
			await tx.devourerControl.deleteMany({ where: { userId } });
			await tx.bankSaving.deleteMany({ where: { userId } });

			// 3. Réinitialiser les compteurs et compétences uniques du User
			await tx.user.update({
				where: { id: userId },
				data: {
					devourerAttacksLeft: 3,
					leader: false,
					engineer: false,
					cooker: false,
					shopKeeper: false,
					merchant: false,
					priest: false,
					teacher: false,
					matelasseur: false,
					messie: false,
					discoveredSkills: [],
					keepSeedReincarnationCount: 0,
					classicReincarnationCount: 0
				}
			});
			await tx.ranking.update({
				where: { userId },
				data: {
					dinozCount: 0,
					points: 0,
					average: 0,
					completion: 0,
					dojo: 0
				}
			});

			// Replace balances and inventory in the same transaction as the reset.
			await tx.userWallet.deleteMany({ where: { userId } });
			await tx.userWallet.createMany({
				data: initialWallets().map(wallet => ({ userId, ...wallet }))
			});
			await grantStarterItemsTx(tx, userId, true);
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);

	// Déconnexion
	reply.clearCookie(ACCESS_TOKEN_COOKIE, authCookieBaseOptions);
	return reply.send({ ok: true });
}
