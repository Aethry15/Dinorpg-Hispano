import type { Prisma } from '../../../../prisma/index.js';
import { getTournamentPrize } from '../../utils/tournamentRewards.js';

type Transaction = Prisma.TransactionClient;

export const MIN_DOJO_TEAMS = 16;

export function calculateDojoSettlement(base: number, beneficiaries: number) {
	if (
		!Number.isSafeInteger(base) ||
		base < 0 ||
		!Number.isInteger(beneficiaries) ||
		beneficiaries < 0 ||
		beneficiaries > 64
	) {
		throw new RangeError('Invalid Dojo settlement');
	}
	let awards = 0;
	for (let rank = 1; rank <= beneficiaries; rank++) awards += getTournamentPrize(rank, base).gold;
	const systemUsed = Math.max(0, awards - base);
	return {
		awards,
		systemUsed,
		systemFunding: beneficiaries === 64 ? Math.floor(base / 10) : systemUsed,
		reserve: Math.max(0, base - awards)
	};
}

export async function recordDojoContribution(
	tx: Transaction,
	tournamentId: string,
	userId: string,
	amount: number,
	kind: 'challenge' | 'skip' | 'friendly'
) {
	await tx.$queryRaw`SELECT id FROM "Tournament" WHERE id = ${tournamentId}::uuid FOR UPDATE`;
	const [settlement] = await tx.$queryRaw<{ exists: boolean }[]>`
		SELECT true AS "exists" FROM "DojoSettlement" WHERE "tournamentId" = ${tournamentId}::uuid`;
	if (settlement) throw new Error('Dojo edition is already being settled');
	await tx.tournament.update({ where: { id: tournamentId }, data: { cashPrice: { increment: amount } } });
	await tx.$executeRaw`
		INSERT INTO "DojoContribution" ("tournamentId", "userId", "kind", "amount")
		VALUES (${tournamentId}::uuid, ${userId}::uuid, ${kind}, ${amount})`;
}

export async function lockDojoEdition(tx: Transaction, tournamentId: string) {
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'dojo:' + tournamentId}, 0))`;
}

export async function transferDojoReserve(tx: Transaction, tournamentId: string) {
	const [amount] = await tx.$queryRaw<{ amount: number }[]>`
		WITH transferred AS (
			UPDATE "DojoSettlement" SET "transferredTo" = ${tournamentId}::uuid
			WHERE "transferredTo" IS NULL AND "completedAt" IS NOT NULL AND "reserve" > 0
			RETURNING "reserve"
		)
		SELECT COALESCE(SUM("reserve"),0)::int AS "amount" FROM transferred`;
	if (amount.amount) {
		await tx.tournament.update({ where: { id: tournamentId }, data: { cashPrice: { increment: amount.amount } } });
	}
}

export async function freezeDojoSettlement(
	tx: Transaction,
	tournamentId: string,
	users: string[],
	cancelled: boolean
): Promise<{ base: number; ranking: string[] }> {
	await tx.$queryRaw`SELECT id FROM "Tournament" WHERE id = ${tournamentId}::uuid FOR UPDATE`;
	const [record] = await tx.$queryRaw<{ base: number; ranking: string[]; cancelled: boolean }[]>`
		SELECT "base", "ranking", "cancelled" FROM "DojoSettlement" WHERE "tournamentId" = ${tournamentId}::uuid`;
	if (record) {
		if (record.cancelled !== cancelled) throw new Error('Dojo settlement state changed');
		return record;
	}
	const tournament = await tx.tournament.findUniqueOrThrow({
		where: { id: tournamentId },
		select: { cashPrice: true }
	});
	const [funds] = await tx.$queryRaw<{ base: number }[]>`
		SELECT (
			COALESCE((SELECT SUM("amount") FROM "DojoContribution" WHERE "tournamentId" = ${tournamentId}::uuid),0)
			+ COALESCE((SELECT SUM("reserve") FROM "DojoSettlement" WHERE "transferredTo" = ${tournamentId}::uuid),0)
		)::int AS "base"`;
	if (funds.base !== tournament.cashPrice) throw new Error('Dojo balance has unverified funds');
	const { awards, systemFunding, systemUsed, reserve } = calculateDojoSettlement(funds.base, users.length);
	await tx.$executeRaw`
		INSERT INTO "DojoSettlement" ("tournamentId", "base", "awards", "systemFunding", "systemUsed", "reserve", "ranking", "cancelled")
		VALUES (${tournamentId}::uuid, ${funds.base}, ${awards}, ${systemFunding},
		        ${systemUsed}, ${reserve}, ${JSON.stringify(users)}::jsonb, ${cancelled})`;
	return { base: funds.base, ranking: users };
}

export async function completeDojoSettlement(tx: Transaction, tournamentId: string) {
	await tx.$executeRaw`
		UPDATE "DojoSettlement" SET "completedAt" = CURRENT_TIMESTAMP
		WHERE "tournamentId" = ${tournamentId}::uuid AND "completedAt" IS NULL`;
}
