import { TournamentPhase } from '@dinorpg/core/models/dojo/tournament.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { TournamentManager } from '../../utils/tournamentManager.js';

type MarketLookupClient = Pick<Prisma.TransactionClient, 'dinoz'>;

export async function assertUserHasDinozAtMarket(userId: string, client: MarketLookupClient = prisma) {
	const dinoz = await client.dinoz.findFirst({
		where: {
			userId,
			placeId: PlaceEnum.PLACE_DU_MARCHE
		},
		select: { id: true }
	});

	if (!dinoz) {
		throw new ExpectedError('noDinozAtMarket');
	}
}

/** Reject selling a Dinoz that is still committed to the current tournament. */
export async function assertDinozNotInActiveTournamentTx(tx: Prisma.TransactionClient, dinozId: number) {
	const tournament = await TournamentManager.getCurrentTournamentState(tx);
	if (!tournament || tournament.phase === TournamentPhase.ENDED) return;

	const commitment = await tx.tournamentTeam.findFirst({
		where: { tournamentId: tournament.id, dinoz: { some: { id: dinozId } } },
		select: { id: true }
	});
	if (commitment) throw new ExpectedError('invalidDinozState');
}
