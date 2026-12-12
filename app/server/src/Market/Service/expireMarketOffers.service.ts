import { MARKET_EXPIRATION_JOB_KEY } from '@dinorpg/core/models/market/constants.js';

import { OfferStatus } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import { lockMarketOfferTx } from '../Helpers/marketLocks.helper.js';

const BATCH_SIZE = 50;
/** Keep reconciliation alive even when no offer is currently scheduled. */
export const MARKET_EXPIRATION_RECONCILIATION_MS = 5 * 60 * 1000;

const dinozSnapshotSelect = {
	id: true,
	name: true,
	display: true,
	level: true,
	raceId: true,
	nbrUpFire: true,
	nbrUpWater: true,
	nbrUpLightning: true,
	nbrUpWood: true,
	nbrUpAir: true,
	status: {
		select: {
			statusId: true
		}
	},
	skills: {
		select: {
			skillId: true
		}
	}
};

export async function expireMarketOffer(offerId: number) {
	return prisma.$transaction(
		async tx => {
			await lockMarketOfferTx(tx, offerId);
			const locked = await tx.offer.updateMany({
				where: {
					id: offerId,
					status: OfferStatus.ONGOING,
					endDate: {
						lte: new Date()
					}
				},
				data: {
					status: OfferStatus.ENDED
				}
			});
			if (locked.count !== 1) {
				return false;
			}
			const offer = await tx.offer.findUnique({
				where: { id: offerId },
				include: {
					seller: {
						select: {
							id: true,
							name: true
						}
					},
					dinoz: {
						select: dinozSnapshotSelect
					},
					bids: {
						orderBy: {
							value: 'desc'
						},
						take: 1
					}
				}
			});
			if (!offer) {
				return false;
			}
			await tx.offer.update({
				where: { id: offer.id },
				data: {
					dinozDetails: offer.dinoz ? JSON.stringify(offer.dinoz) : null
				}
			});
			return true;
		},
		{ maxWait: 5_000, timeout: 30_000 }
	);
}

export async function expireDueMarketOffers() {
	const dueOffers = await prisma.offer.findMany({
		where: {
			status: OfferStatus.ONGOING,
			endDate: {
				lte: new Date()
			}
		},
		select: {
			id: true
		},
		orderBy: {
			endDate: 'asc'
		},
		take: BATCH_SIZE
	});

	let processed = 0;

	for (const offer of dueOffers) {
		const expired = await expireMarketOffer(offer.id);

		if (expired) {
			processed++;
		}
	}

	return {
		processed
	};
}

export async function getNextMarketOfferExpirationDate(now = new Date()): Promise<Date> {
	const nextOffer = await prisma.offer.findFirst({
		where: {
			status: OfferStatus.ONGOING
		},
		select: {
			endDate: true
		},
		orderBy: {
			endDate: 'asc'
		}
	});

	const reconciliationAt = new Date(now.getTime() + MARKET_EXPIRATION_RECONCILIATION_MS);
	return nextOffer && nextOffer.endDate < reconciliationAt ? nextOffer.endDate : reconciliationAt;
}

export async function scheduleNextMarketOfferExpiration(): Promise<Date | null> {
	const nextRunAt = await getNextMarketOfferExpirationDate();

	await prisma.jobDefinition.update({
		where: {
			key: MARKET_EXPIRATION_JOB_KEY
		},
		data: {
			nextRunAt
		}
	});

	return nextRunAt;
}

/** Scheduling is post-commit bookkeeping: report failures without misreporting a committed market action. */
export async function scheduleMarketExpirationAfterCommit(
	schedule: () => Promise<unknown>,
	log: { error: Function },
	action: string
): Promise<void> {
	try {
		await schedule();
	} catch (error) {
		log.error(
			{ error, category: 'market', action: 'expiration_schedule_failed', committedAction: action },
			'Market operation committed, but expiration scheduling failed; startup reconciliation will recompute it.'
		);
	}
}
