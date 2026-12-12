import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import { DinozState, MoneyType, OfferStatus } from '../../../prisma/index.js';
import { bidMarketOffer } from '../../src/Market/Service/bidMarketOffer.service.js';
import { cancelMarketOffer } from '../../src/Market/Service/cancelMarketOffer.service.js';
import { claimMarketOffer } from '../../src/Market/Service/claimMarketOffer.service.js';
import { createMarketOffer } from '../../src/Market/Service/createMarketOffer.service.js';

const mocks = vi.hoisted(() => ({
	transaction: vi.fn(),
	findOffer: vi.fn(),
	lockAccounts: vi.fn(),
	lockSeller: vi.fn(),
	lockOffer: vi.fn(),
	assertAtMarket: vi.fn(),
	assertOwns: vi.fn(),
	assertCanReceive: vi.fn(),
	removeContent: vi.fn(),
	addContent: vi.fn(),
	assertNotConcentrating: vi.fn(),
	createGameLog: vi.fn(),
	scheduleExpiration: vi.fn(),
	discoverSkills: vi.fn(),
	transferRanking: vi.fn(),
	refundTickets: vi.fn(),
	assertNotInActiveTournament: vi.fn()
}));

vi.mock('../../src/prisma.js', () => ({
	prisma: {
		$transaction: mocks.transaction,
		offer: { findFirst: mocks.findOffer }
	}
}));
vi.mock('../../src/Market/Helpers/marketLocks.helper.js', () => ({
	lockMarketAccountsTx: mocks.lockAccounts,
	lockMarketSellerTx: mocks.lockSeller,
	lockMarketOfferTx: mocks.lockOffer
}));
vi.mock('../../src/Market/Helpers/market.helper.js', () => ({
	assertUserHasDinozAtMarket: mocks.assertAtMarket,
	assertDinozNotInActiveTournamentTx: mocks.assertNotInActiveTournament
}));
vi.mock('../../src/Market/Helpers/marketInventory.helper.js', () => ({
	assertUserOwnsOfferContent: mocks.assertOwns,
	assertUserCanReceiveOfferContent: mocks.assertCanReceive,
	removeOfferContentFromInventoryTx: mocks.removeContent,
	addOfferContentToInventoryTx: mocks.addContent
}));
vi.mock('../../src/Dinoz/Controller/concentrationDinoz.controller.js', () => ({
	assertDinozNotConcentratingTx: mocks.assertNotConcentrating
}));
vi.mock('../../src/Gamelog/Controller/gamelog.controller.js', () => ({ createGameLog: mocks.createGameLog }));
vi.mock('../../src/Market/Service/expireMarketOffers.service.js', () => ({
	scheduleNextMarketOfferExpiration: mocks.scheduleExpiration,
	scheduleMarketExpirationAfterCommit: async (
		schedule: () => Promise<unknown>,
		log: { error: Function },
		action: string
	) => {
		try {
			await schedule();
		} catch (error) {
			log.error({ error, committedAction: action }, 'Market operation committed, expiration scheduling failed');
		}
	}
}));
vi.mock('../../src/Skill/Controller/discoveredUserSkills.controller.js', () => ({
	discoverUserSkillsTx: mocks.discoverSkills
}));
vi.mock('../../src/Market/Helpers/marketRanking.helper.js', () => ({ transferDinozRankingTx: mocks.transferRanking }));
vi.mock('../../src/User/Controller/money.controller.js', () => ({ addTreasureTicketTx: mocks.refundTickets }));

const seller = 'seller-account';
const buyer = 'buyer-account';
const endDate = new Date('2099-12-01T12:00:00.000Z');

function request(userId: string, params: Record<string, unknown>, body: Record<string, unknown> = {}) {
	return {
		user: { id: userId },
		params,
		body,
		log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
		id: 'request-id'
	} as never;
}

function reply() {
	return { send: vi.fn((body: unknown) => body) } as never;
}

function offer(overrides: Record<string, unknown> = {}) {
	return {
		id: 73,
		sellerId: seller,
		dinozId: null,
		dinozDetails: null,
		total: 1000,
		endDate,
		status: OfferStatus.ENDED,
		items: [],
		dinoz: null,
		bids: [{ id: 901, userId: buyer, value: 2 }],
		...overrides
	};
}

const bidLoggedAt = new Date('2099-12-01T11:00:00.000Z');

/** Retained OfferBid log written in the same transaction as the winning bid 901. */
function fundedBidLog(overrides: Record<string, unknown> = {}) {
	return {
		type: 'OfferBid',
		userId: buyer,
		values: [],
		createdAt: bidLoggedAt,
		metadata: {
			offerId: 73,
			bidId: 901,
			value: 2,
			currency: MoneyType.TREASURE_TICKET,
			sellerId: seller,
			previousTopBid: null
		},
		...overrides
	};
}

/** gameLog.findMany is read twice by the evidence helper: offer logs, then admin wallet logs. */
function evidenceLogs(offerLogs: unknown[], adminWalletLogs: unknown[] = []) {
	return { findMany: vi.fn().mockResolvedValueOnce(offerLogs).mockResolvedValueOnce(adminWalletLogs) };
}

function setupTransaction(tx: Record<string, any>) {
	mocks.transaction.mockImplementation(async (callback: (client: Prisma.TransactionClient) => Promise<unknown>) =>
		callback(tx as Prisma.TransactionClient)
	);
}

describe('market service transaction boundaries', () => {
	it('does not create an offer when the conditional Dinoz transition loses a race', async () => {
		const create = vi.fn();
		const remove = vi.fn();
		const tx = {
			user: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: seller, name: 'Seller' }) },
			mtDungeonRun: { findMany: vi.fn().mockResolvedValue([]) },
			dinozStatus: { findFirst: vi.fn().mockResolvedValue(null) },
			dinoz: {
				findMany: vi.fn().mockResolvedValue([{ id: 12, leaderId: null }]),
				findFirst: vi.fn().mockResolvedValue({
					id: 12,
					placeId: PlaceEnum.PLACE_DU_MARCHE,
					state: null,
					leaderId: null,
					followers: [],
					items: [],
					concentration: null,
					devourerDefendedId: null,
					DojoTeam: [],
					mtDungeonRuns: []
				}),
				updateMany: vi.fn().mockResolvedValue({ count: 0 })
			},
			offer: { findFirst: vi.fn(), create }
		};
		mocks.removeContent.mockImplementation(remove);
		setupTransaction(tx);

		await expect(
			createMarketOffer(request(seller, {}, { dinozId: 12, total: 5000, items: [], ingredients: [] }), reply())
		).rejects.toThrow('invalidDinozState');

		expect(mocks.lockAccounts).toHaveBeenCalledWith(tx, [seller]);
		expect(mocks.lockSeller).toHaveBeenCalledWith(tx, seller);
		expect(tx.dinoz.updateMany).toHaveBeenCalledOnce();
		expect(tx.offer.create).not.toHaveBeenCalled();
		expect(remove).not.toHaveBeenCalled();
	});

	it.each([
		['a Devorer defense assignment', { devourerDefendedId: 44, mtDungeonRuns: [] }],
		[
			'an unfought Dojo opponent slot',
			{ devourerDefendedId: null, DojoTeam: [{ id: 'active-dojo-slot' }], mtDungeonRuns: [] }
		],
		['an active dungeon run', { devourerDefendedId: null, mtDungeonRuns: [{ id: 'active-run' }] }]
	])('rejects listing a Dinoz with %s before changing its state', async (_label, externalRelation) => {
		const updateMany = vi.fn();
		const create = vi.fn();
		const { mtDungeonRuns, ...relations } = externalRelation;
		const tx = {
			user: { findUniqueOrThrow: vi.fn().mockResolvedValue({ id: seller, name: 'Seller' }) },
			mtDungeonRun: { findMany: vi.fn().mockResolvedValue(mtDungeonRuns) },
			dinoz: {
				findMany: vi.fn().mockResolvedValue([{ id: 12, leaderId: null }]),
				findFirst: vi.fn().mockResolvedValue({
					id: 12,
					placeId: PlaceEnum.PLACE_DU_MARCHE,
					state: null,
					leaderId: null,
					followers: [],
					items: [],
					concentration: null,
					DojoTeam: [],
					...relations
				}),
				updateMany
			},
			offer: { findFirst: vi.fn(), create }
		};
		setupTransaction(tx);

		await expect(
			createMarketOffer(request(seller, {}, { dinozId: 12, total: 5000, items: [], ingredients: [] }), reply())
		).rejects.toThrow('invalidDinozState');

		expect(updateMany).not.toHaveBeenCalled();
		if (mtDungeonRuns.length) {
			expect(tx.mtDungeonRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
				where: {
					OR: [
						{ leaderDinozId: { in: [12] } },
						{ leaderDinoz: { leaderId: { in: [12] } } }
					]
				}
			}));
		}
		expect(create).not.toHaveBeenCalled();
	});

	it('does not return offer content if conditional cancellation loses the claim race', async () => {
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue({
					id: 73,
					sellerId: seller,
					status: OfferStatus.ONGOING,
					items: [{ itemId: 4, quantity: 1, isIngredient: false }],
					bids: [],
					dinozId: null,
					dinoz: null
				}),
				deleteMany: vi.fn().mockResolvedValue({ count: 0 })
			}
		};
		setupTransaction(tx);

		await expect(cancelMarketOffer(request(seller, { offerId: '73' }), reply())).rejects.toThrow('invalidOffer');

		expect(mocks.lockAccounts).toHaveBeenCalledWith(tx, [seller]);
		expect(mocks.lockOffer).toHaveBeenCalledWith(tx, 73);
		expect(mocks.addContent).not.toHaveBeenCalled();
		expect(mocks.createGameLog).not.toHaveBeenCalled();
	});

	it('does not pay or deliver a claim when the ended-to-claimed CAS fails', async () => {
		const endedOffer = offer();
		mocks.findOffer.mockResolvedValue(endedOffer);
		const update = vi.fn();
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(endedOffer),
				updateMany: vi.fn().mockResolvedValue({ count: 0 })
			},
			user: { findUnique: vi.fn().mockResolvedValue({ id: buyer }) },
			userWallet: { update },
			dinoz: { updateMany: vi.fn() }
		};
		setupTransaction(tx);

		await expect(claimMarketOffer(request(seller, { offerId: '73' }), reply())).rejects.toThrow('invalidOffer');

		expect(mocks.lockAccounts).toHaveBeenCalledWith(tx, [seller, seller, buyer]);
		expect(mocks.lockOffer).toHaveBeenCalledWith(tx, 73);
		expect(update).not.toHaveBeenCalled();
		expect(tx.dinoz.updateMany).not.toHaveBeenCalled();
		expect(mocks.addContent).not.toHaveBeenCalled();
	});

	it('returns content to the seller without a fictitious payout when a winner is missing', async () => {
		const endedOffer = offer({ bids: [{ id: 901, userId: null, value: 2 }] });
		mocks.findOffer.mockResolvedValue(endedOffer);
		const update = vi.fn();
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(endedOffer),
				updateMany: vi.fn().mockResolvedValue({ count: 1 })
			},
			user: { findUnique: vi.fn() },
			userWallet: { update },
			dinoz: { updateMany: vi.fn() }
		};
		setupTransaction(tx);

		await claimMarketOffer(request(seller, { offerId: '73' }), reply());

		expect(update).not.toHaveBeenCalled();
		expect(mocks.assertCanReceive).toHaveBeenCalledWith(seller, expect.objectContaining({ dinozId: null }), tx);
		expect(mocks.addContent).toHaveBeenCalledWith(tx, seller, [], []);
	});

	it('delivers recoverable sellerless legacy content to its verified funded winner without creating seller gold', async () => {
		const endedOffer = offer({
			sellerId: null,
			items: [{ id: 1, itemId: 4, quantity: 2, isIngredient: false }]
		});
		mocks.findOffer.mockResolvedValue(endedOffer);
		const walletUpdate = vi.fn();
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(endedOffer),
				updateMany: vi.fn().mockResolvedValue({ count: 1 })
			},
			user: { findUnique: vi.fn().mockResolvedValue({ id: buyer }) },
			userWallet: { update: walletUpdate },
			dinoz: { updateMany: vi.fn() },
			gameLog: evidenceLogs([fundedBidLog({ metadata: { ...fundedBidLog().metadata, sellerId: null } })])
		};
		setupTransaction(tx);

		await claimMarketOffer(request(buyer, { offerId: '73' }), reply());

		expect(mocks.lockAccounts).toHaveBeenCalledWith(tx, [buyer, null, buyer]);
		expect(tx.offer.updateMany).toHaveBeenCalledWith({
			where: { id: 73, sellerId: null, status: OfferStatus.ENDED },
			data: { status: OfferStatus.CLAIMED }
		});
		expect(mocks.assertCanReceive).toHaveBeenCalledWith(buyer, expect.objectContaining({ dinozId: null }), tx);
		expect(mocks.addContent).toHaveBeenCalledWith(tx, buyer, [{ itemId: 4, quantity: 2 }], []);
		expect(walletUpdate).not.toHaveBeenCalled();
		expect(mocks.createGameLog).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'GoldWon' }), tx);
	});

	it('refunds a verified winning bid once when the advertised Dinoz is missing and preserves residual contents', async () => {
		const endedOffer = offer({
			dinozId: 12,
			dinoz: null,
			items: [{ id: 1, itemId: 4, quantity: 2, isIngredient: false }]
		});
		mocks.findOffer.mockResolvedValue(endedOffer);
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(endedOffer),
				updateMany: vi.fn().mockResolvedValue({ count: 1 })
			},
			user: { findUnique: vi.fn().mockResolvedValue({ id: buyer }) },
			userWallet: { update: vi.fn() },
			dinoz: { updateMany: vi.fn() },
			gameLog: evidenceLogs([fundedBidLog()])
		};
		setupTransaction(tx);

		await claimMarketOffer(request(buyer, { offerId: '73' }), reply());

		expect(mocks.refundTickets).toHaveBeenCalledOnce();
		expect(mocks.refundTickets).toHaveBeenCalledWith(tx, buyer, 2);
		expect(mocks.assertCanReceive).not.toHaveBeenCalled();
		expect(mocks.addContent).not.toHaveBeenCalled();
		expect(tx.userWallet.update).not.toHaveBeenCalled();
		// 317E: the refund leaves its own settlement record in the same transaction.
		expect(mocks.createGameLog).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'OfferWon',
				userId: buyer,
				metadata: expect.objectContaining({
					offerId: 73,
					bidId: 901,
					settlement: 'missingDinozRefund',
					refundedValue: 2
				})
			}),
			tx
		);
	});

	it('transfers the Dinoz conditionally and detaches residual followers without rewriting their data', async () => {
		const dinoz = {
			id: 12,
			userId: seller,
			level: 20,
			state: DinozState.selling,
			skills: [{ skillId: 9 }],
			followers: [{ id: 13, userId: 'residual-owner' }]
		};
		const endedOffer = offer({ dinozId: 12, dinoz });
		mocks.findOffer.mockResolvedValue(endedOffer);
		const dinozUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(endedOffer),
				updateMany: vi.fn().mockResolvedValue({ count: 1 })
			},
			user: { findUnique: vi.fn().mockResolvedValue({ id: buyer }) },
			userWallet: { update: vi.fn() },
			dinoz: { updateMany: dinozUpdateMany, findMany: vi.fn().mockResolvedValue([{ id: 12, leaderId: null }]) },
			mtDungeonRun: { findMany: vi.fn().mockResolvedValue([]) },
			dinozStatus: { findFirst: vi.fn().mockResolvedValue(null) }
		};
		mocks.discoverSkills.mockResolvedValue({ discoveredSkills: [], rewardUnlocked: undefined });
		setupTransaction(tx);

		await claimMarketOffer(request(buyer, { offerId: '73' }), reply());

		expect(dinozUpdateMany).toHaveBeenNthCalledWith(1, {
			where: { id: 12, userId: seller, state: DinozState.selling },
			data: { userId: buyer, state: null, leaderId: null }
		});
		expect(dinozUpdateMany).toHaveBeenNthCalledWith(2, {
			where: { id: { in: [13] }, leaderId: 12 },
			data: { leaderId: null }
		});
		expect(mocks.transferRanking).toHaveBeenCalledOnce();
		expect(mocks.createGameLog).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'OfferWon', userId: buyer, actorUserId: buyer }),
			tx
		);
		expect(mocks.addContent).toHaveBeenCalledWith(tx, buyer, [], []);
	});

	it('preserves ticket conversion and only debits after the protected offer reread', async () => {
		const ongoingOffer = offer({
			status: OfferStatus.ONGOING,
			total: 5001,
			bids: [{ id: 901, userId: 'previous-bidder', value: 2 }]
		});
		mocks.findOffer.mockResolvedValue(ongoingOffer);
		const walletUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(ongoingOffer),
				create: vi.fn().mockResolvedValue({ id: 902 })
			},
			offerBid: { create: vi.fn().mockResolvedValue({ id: 902 }) },
			userWallet: { updateMany: walletUpdateMany, update: vi.fn() },
			user: { findUniqueOrThrow: vi.fn().mockResolvedValue({ name: 'Buyer' }) }
		};
		setupTransaction(tx);

		await bidMarketOffer(request(buyer, { offerId: '73' }, { value: 6 }), reply());

		expect(mocks.lockAccounts).toHaveBeenCalledWith(tx, [buyer, 'previous-bidder', null]);
		expect(mocks.lockOffer).toHaveBeenCalledWith(tx, 73);
		expect(mocks.lockOffer.mock.invocationCallOrder[0]).toBeLessThan(tx.offer.findFirst.mock.invocationCallOrder[0]);
		expect(tx.offer.findFirst.mock.invocationCallOrder[0]).toBeLessThan(walletUpdateMany.mock.invocationCallOrder[0]);
		expect(walletUpdateMany).toHaveBeenCalledWith({
			where: { userId: buyer, type: MoneyType.TREASURE_TICKET, amount: { gte: 6 } },
			data: { amount: { decrement: 6 } }
		});
		expect(tx.offerBid.create).toHaveBeenCalledOnce();
	});

	it('aborts a claim before any write when the top bid changed after the provisional read (207A)', async () => {
		mocks.findOffer.mockResolvedValue(offer());
		const tx = {
			offer: {
				findFirst: vi.fn().mockResolvedValue(offer({ bids: [{ id: 955, userId: 'late-bidder', value: 3 }] })),
				updateMany: vi.fn()
			},
			user: { findUnique: vi.fn() },
			userWallet: { update: vi.fn() },
			dinoz: { updateMany: vi.fn() }
		};
		setupTransaction(tx);

		await expect(claimMarketOffer(request(buyer, { offerId: '73' }), reply())).rejects.toThrow('invalidOffer');

		expect(tx.offer.updateMany).not.toHaveBeenCalled();
		expect(tx.userWallet.update).not.toHaveBeenCalled();
		expect(mocks.addContent).not.toHaveBeenCalled();
	});

	it('aborts a claim when the advertised Dinoz followers changed after the provisional read (207A)', async () => {
		const dinoz = { id: 12, userId: seller, level: 5, state: DinozState.selling, skills: [], followers: [] };
		mocks.findOffer.mockResolvedValue(offer({ dinozId: 12, dinoz }));
		const tx = {
			offer: {
				findFirst: vi
					.fn()
					.mockResolvedValue(
						offer({ dinozId: 12, dinoz: { ...dinoz, followers: [{ id: 13, userId: 'other-owner' }] } })
					),
				updateMany: vi.fn()
			},
			user: { findUnique: vi.fn() },
			userWallet: { update: vi.fn() },
			dinoz: { updateMany: vi.fn() }
		};
		setupTransaction(tx);

		await expect(claimMarketOffer(request(buyer, { offerId: '73' }), reply())).rejects.toThrow('invalidOffer');

		expect(tx.dinoz.updateMany).not.toHaveBeenCalled();
		expect(tx.offer.updateMany).not.toHaveBeenCalled();
	});

	it('rejects a bid that does not exceed the current top bid without refunding or debiting', async () => {
		const ongoingOffer = offer({
			status: OfferStatus.ONGOING,
			total: 1000,
			bids: [{ id: 901, userId: 'previous-bidder', value: 5 }]
		});
		mocks.findOffer.mockResolvedValue(ongoingOffer);
		const tx = {
			offer: { findFirst: vi.fn().mockResolvedValue(ongoingOffer) },
			offerBid: { create: vi.fn() },
			userWallet: { updateMany: vi.fn(), update: vi.fn() },
			user: { findUniqueOrThrow: vi.fn() }
		};
		setupTransaction(tx);

		await expect(bidMarketOffer(request(buyer, { offerId: '73' }, { value: 5 }), reply())).rejects.toThrow(
			'bidIsLower'
		);

		expect(tx.userWallet.update).not.toHaveBeenCalled();
		expect(tx.userWallet.updateMany).not.toHaveBeenCalled();
		expect(tx.offerBid.create).not.toHaveBeenCalled();
		expect(mocks.createGameLog).not.toHaveBeenCalled();
	});

	describe('legacy recoveries require combined funding evidence (316B)', () => {
		const missingDinozOffer = () =>
			offer({ dinozId: 12, dinoz: null, items: [{ id: 1, itemId: 4, quantity: 2, isIngredient: false }] });
		const sellerlessOffer = () =>
			offer({ sellerId: null, items: [{ id: 1, itemId: 4, quantity: 2, isIngredient: false }] });

		function legacyTx(endedOffer: ReturnType<typeof offer>, gameLog: ReturnType<typeof evidenceLogs>) {
			return {
				offer: {
					findFirst: vi.fn().mockResolvedValue(endedOffer),
					updateMany: vi.fn().mockResolvedValue({ count: 1 })
				},
				user: { findUnique: vi.fn().mockResolvedValue({ id: buyer }) },
				userWallet: { update: vi.fn() },
				dinoz: { updateMany: vi.fn() },
				gameLog
			};
		}

		it.each([
			['the bid log is missing (expired or never written)', [], [], 'missingBidLog'],
			[
				'the bid log amount differs',
				[fundedBidLog({ metadata: { ...fundedBidLog().metadata, value: 3 } })],
				[],
				'missingBidLog'
			],
			['the bid log belongs to another user', [fundedBidLog({ userId: 'someone-else' })], [], 'missingBidLog'],
			[
				'the bid log has another currency',
				[fundedBidLog({ metadata: { ...fundedBidLog().metadata, currency: MoneyType.GOLD } })],
				[],
				'missingBidLog'
			],
			['two logs claim the same bid', [fundedBidLog(), fundedBidLog()], [], 'ambiguousBidLog'],
			[
				'a later bid recorded the winner as refunded previous top bid',
				[
					fundedBidLog(),
					fundedBidLog({
						userId: 'outbidder',
						metadata: {
							offerId: 73,
							bidId: 950,
							value: 5,
							currency: MoneyType.TREASURE_TICKET,
							previousTopBid: { userId: buyer, value: 2 }
						}
					})
				],
				[],
				'bidSuperseded'
			],
			[
				'the offer already has a settlement record',
				[
					fundedBidLog(),
					{ type: 'OfferWon', userId: buyer, values: [], createdAt: bidLoggedAt, metadata: { offerId: 73 } }
				],
				[],
				'priorSettlement'
			],
			[
				'an administrator adjusted the winner tickets after the bid',
				[fundedBidLog()],
				[
					{
						type: 'AdminAddMoney',
						userId: buyer,
						values: [buyer, MoneyType.TREASURE_TICKET, '2'],
						createdAt: new Date('2099-12-01T11:30:00.000Z'),
						metadata: { section: 'wallet', payload: { type: MoneyType.TREASURE_TICKET, amount: 2 } }
					}
				],
				'adminWalletAdjustment'
			]
		])('keeps a missing-Dinoz offer ENDED for review when %s', async (_label, offerLogs, adminLogs, reason) => {
			const endedOffer = missingDinozOffer();
			mocks.findOffer.mockResolvedValue(endedOffer);
			const tx = legacyTx(endedOffer, evidenceLogs(offerLogs, adminLogs));
			setupTransaction(tx);
			const req = request(buyer, { offerId: '73' });

			await expect(claimMarketOffer(req, reply())).rejects.toThrow('invalidOffer');

			expect(tx.offer.updateMany).not.toHaveBeenCalled();
			expect(mocks.refundTickets).not.toHaveBeenCalled();
			expect(mocks.addContent).not.toHaveBeenCalled();
			expect(mocks.createGameLog).not.toHaveBeenCalled();
			expect((req as any).log.warn).toHaveBeenCalledWith(
				expect.objectContaining({ action: 'legacy_claim_pending_review', offerId: 73, reason }),
				expect.any(String)
			);
		});

		it('keeps a sellerless offer ENDED without delivering content when the bid log is missing', async () => {
			const endedOffer = sellerlessOffer();
			mocks.findOffer.mockResolvedValue(endedOffer);
			const tx = legacyTx(endedOffer, evidenceLogs([]));
			setupTransaction(tx);

			await expect(claimMarketOffer(request(buyer, { offerId: '73' }), reply())).rejects.toThrow('invalidOffer');

			expect(tx.offer.updateMany).not.toHaveBeenCalled();
			expect(mocks.addContent).not.toHaveBeenCalled();
			expect(mocks.refundTickets).not.toHaveBeenCalled();
			expect(tx.userWallet.update).not.toHaveBeenCalled();
		});

		it('accepts an administrator adjustment of another currency as non-contradictory', async () => {
			const endedOffer = missingDinozOffer();
			mocks.findOffer.mockResolvedValue(endedOffer);
			const tx = legacyTx(
				endedOffer,
				evidenceLogs(
					[fundedBidLog()],
					[
						{
							type: 'AdminAddMoney',
							userId: buyer,
							values: [buyer, MoneyType.GOLD, '500'],
							createdAt: new Date('2099-12-01T11:30:00.000Z'),
							metadata: { section: 'wallet', payload: { type: MoneyType.GOLD, amount: 500 } }
						}
					]
				)
			);
			setupTransaction(tx);

			await claimMarketOffer(request(buyer, { offerId: '73' }), reply());

			expect(mocks.refundTickets).toHaveBeenCalledOnce();
		});

		it('reads the evidence only after the account and offer locks', async () => {
			const endedOffer = missingDinozOffer();
			mocks.findOffer.mockResolvedValue(endedOffer);
			const order: string[] = [];
			mocks.lockAccounts.mockImplementation(async () => order.push('accounts'));
			mocks.lockOffer.mockImplementation(async () => order.push('offer'));
			const gameLog = {
				findMany: vi.fn().mockImplementation(async (args: { where: { type: { in: string[] } } }) => {
					order.push('evidence');
					return args.where.type.in.includes('OfferBid') ? [fundedBidLog()] : [];
				})
			};
			const tx = legacyTx(endedOffer, gameLog as never);
			tx.offer.updateMany.mockImplementation(async () => {
				order.push('cas');
				return { count: 1 };
			});
			setupTransaction(tx);

			await claimMarketOffer(request(buyer, { offerId: '73' }), reply());

			expect(order).toEqual(['accounts', 'offer', 'evidence', 'evidence', 'cas']);
			expect(gameLog.findMany).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ where: expect.objectContaining({ metadata: { path: ['offerId'], equals: 73 } }) })
			);
		});

		it('does not consult legacy evidence for an ordinary seller-backed claim', async () => {
			const endedOffer = offer();
			mocks.findOffer.mockResolvedValue(endedOffer);
			const gameLog = { findMany: vi.fn() };
			const tx = {
				offer: {
					findFirst: vi.fn().mockResolvedValue(endedOffer),
					updateMany: vi.fn().mockResolvedValue({ count: 1 })
				},
				user: { findUnique: vi.fn().mockResolvedValue({ id: buyer }) },
				userWallet: { update: vi.fn() },
				dinoz: { updateMany: vi.fn() },
				gameLog
			};
			setupTransaction(tx);

			await claimMarketOffer(request(buyer, { offerId: '73' }), reply());

			expect(gameLog.findMany).not.toHaveBeenCalled();
			expect(tx.userWallet.update).toHaveBeenCalledOnce();
		});
	});
});
