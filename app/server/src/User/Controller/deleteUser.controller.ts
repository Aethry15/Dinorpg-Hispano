import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import bcrypt from 'bcrypt';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { ACCESS_TOKEN_COOKIE, authCookieBaseOptions } from '../../config/cookie.js';
import { assertNoDemyomCurseTx } from '../../Dinoz/demyomCurseRestriction.js';
import {
	cleanMarketForAccountDeletionTx,
	getMarketAccountCleanupSnapshot,
	lockMarketAccountCleanupTx
} from '../../Market/Helpers/cleanMarketForAccountDeletion.helper.js';
import { prisma } from '../../prisma.js';

export async function deleteUser(req: FastifyRequest<{ Body: { password: string } }>, reply: FastifyReply) {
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
			await assertNoDemyomCurseTx(tx, userId, 'delete');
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

			if (user.ClanMember || user.leaderOf) {
				throw new ExpectedError('userInClan');
			}

			// 1. Nettoyer le marché
			await cleanMarketForAccountDeletionTx(tx, userId, marketOffers, 'delete');

			// 2. Nettoyage manuel des tables sans onDelete: Cascade
			await tx.userWallet.deleteMany({ where: { userId } });
			await tx.userProfile.deleteMany({ where: { userId } });
			await tx.ranking.deleteMany({ where: { userId } });
			await tx.devourerControl.deleteMany({ where: { userId } });
			await tx.clanJoinRequest.deleteMany({ where: { userId } });

			// 3. Anonymiser les traces du joueur (conversations, clan, marché)
			await tx.message.updateMany({
				where: { senderId: userId },
				data: { senderNameSnapshot: 'inconnu' }
			});
			await tx.participant.updateMany({
				where: { userId: userId },
				data: { userNameSnapshot: 'inconnu' }
			});
			await tx.clanMessage.updateMany({
				where: { authorId: userId },
				data: { authorName: 'inconnu' }
			});
			await tx.offer.updateMany({
				where: { sellerId: userId },
				data: { sellerName: 'inconnu' }
			});
			await tx.offerBid.updateMany({
				where: { userId: userId },
				data: { userName: 'inconnu' }
			});

			await tx.betaAdmissionRequest.updateMany({
				where: { consumedAt: { not: null }, receipt: { userId } },
				data: { email: '', name: '' }
			});

			// 4. Supprimer le User (ce qui supprimera le reste en cascade ou mettra SetNull selon les relations)
			await tx.user.delete({
				where: { id: userId }
			});
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);

	// Déconnexion
	reply.clearCookie(ACCESS_TOKEN_COOKIE, authCookieBaseOptions);
	return reply.send({ ok: true });
}
