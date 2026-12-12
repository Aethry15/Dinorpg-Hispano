import { TournamentPhase } from '@dinorpg/core/models/dojo/tournament.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../../../prisma/index.js';
import { assertDinozNotInActiveTournamentTx } from '../../src/Market/Helpers/market.helper.js';

const mocks = vi.hoisted(() => ({ getCurrent: vi.fn() }));

vi.mock('../../src/utils/tournamentManager.js', () => ({
	TournamentManager: { getCurrentTournamentState: mocks.getCurrent }
}));

describe('market publication tournament guard', () => {
	const tx = {
		tournamentTeam: { findFirst: vi.fn() }
	} as unknown as Prisma.TransactionClient;

	beforeEach(() => {
		mocks.getCurrent.mockReset();
		vi.mocked(tx.tournamentTeam.findFirst).mockReset();
	});

	it('allows publication when there is no active tournament', async () => {
		mocks.getCurrent.mockResolvedValue(null);

		await expect(assertDinozNotInActiveTournamentTx(tx, 12)).resolves.toBeUndefined();
		expect(vi.mocked(tx.tournamentTeam.findFirst)).not.toHaveBeenCalled();
	});

	it('allows publication for a Dinoz without a team in the current tournament', async () => {
		mocks.getCurrent.mockResolvedValue({ id: 'tournament-1', phase: TournamentPhase.QUALIFICATION });
		vi.mocked(tx.tournamentTeam.findFirst).mockResolvedValue(null);

		await expect(assertDinozNotInActiveTournamentTx(tx, 12)).resolves.toBeUndefined();
		expect(vi.mocked(tx.tournamentTeam.findFirst)).toHaveBeenCalledWith({
			where: { tournamentId: 'tournament-1', dinoz: { some: { id: 12 } } },
			select: { id: true }
		});
	});

	it('rejects publication while a Dinoz belongs to a non-ended tournament team', async () => {
		mocks.getCurrent.mockResolvedValue({ id: 'tournament-1', phase: TournamentPhase.FINALS });
		// Complete TournamentTeam row (every scalar of the model) committed to the current tournament.
		vi.mocked(tx.tournamentTeam.findFirst).mockResolvedValue({
			id: 'team-1',
			dojoId: 'dojo-1',
			teamCount: 1,
			tournamentId: 'tournament-1',
			poolNumber: 3,
			poolWins: 1,
			poolLosses: 0,
			poolQualified: false,
			poolEliminated: false,
			finalSeed: null
		});

		await expect(assertDinozNotInActiveTournamentTx(tx, 12)).rejects.toThrow('invalidDinozState');
	});

	it('allows publication after the current tournament is ended', async () => {
		mocks.getCurrent.mockResolvedValue({ id: 'tournament-1', phase: TournamentPhase.ENDED });

		await expect(assertDinozNotInActiveTournamentTx(tx, 12)).resolves.toBeUndefined();
		expect(vi.mocked(tx.tournamentTeam.findFirst)).not.toHaveBeenCalled();
	});
});
