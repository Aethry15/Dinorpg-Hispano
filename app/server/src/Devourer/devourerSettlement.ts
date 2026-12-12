import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { Ingredient, ingredientList } from '@dinorpg/core/models/ingredients/ingredientList.js';
import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';

import type { Prisma } from '../../../prisma/index.js';
import { newNotif } from '../Notification/Service/notification.service.js';
import { prisma } from '../prisma.js';
import { lockUserGameplayTransaction } from '../utils/database/userGameplayLock.js';

export const DEVOURER_PLACES = [
	PlaceEnum.DEVOREUSE_DE_L_EST,
	PlaceEnum.DEVOREUSE_DU_NORD,
	PlaceEnum.DEVOREUSE_DE_L_OUEST
];
const ingredientId = Ingredient.GRAINE_DE_DEVOREUSE;
const seedsPerTerritory = 3;
const utcDayMs = 86_400_000;

export async function lockDevourerTerritoryTx(tx: Prisma.TransactionClient, placeId: number) {
	// Keep the namespace in sync with the ownership trigger, including cascaded deletions.
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(62064, ${placeId}::integer)`;
}

type Ownership = { id: number; ownerId: string | null };

async function ownerAtCutoff(tx: Prisma.TransactionClient, placeId: number, cutoff: Date) {
	// The cut precedes changes stamped exactly at 00:00, at full database precision.
	const [owner] = await tx.$queryRaw<Ownership[]>`
		SELECT "id", "ownerId"
		FROM "devourer_ownership_event"
		WHERE "placeId" = ${placeId}
		  AND "effectiveAt" < ${cutoff.toISOString()}::timestamptz
		  AND ${cutoff.toISOString()}::timestamptz <= devourer_utc_now()
		ORDER BY "effectiveAt" DESC, "id" DESC
		LIMIT 1
	`;
	return owner;
}

async function grantSeeds(tx: Prisma.TransactionClient, userId: string): Promise<number> {
	const user = await tx.user.findUnique({ where: { id: userId }, select: { shopKeeper: true } });
	if (!user) return 0;
	const base = ingredientList[ingredientId].maxQuantity;
	const maximum = user.shopKeeper ? Math.round(base * 1.5) : base;
	await tx.userIngredients.createMany({ data: { userId, ingredientId, quantity: 0 }, skipDuplicates: true });
	const [row] = await tx.$queryRaw<{ quantity: number }[]>`
		SELECT "quantity" FROM "user_ingredients"
		WHERE "userId" = ${userId}::uuid AND "ingredientId" = ${ingredientId}
		FOR UPDATE
	`;
	if (!row) throw new Error('Devourer seed inventory row disappeared during settlement');
	const quantity = Math.max(0, Math.min(seedsPerTerritory, maximum - row.quantity));
	if (quantity > 0) {
		await tx.userIngredients.update({
			where: { ingredientId_userId: { userId, ingredientId } },
			data: { quantity: { increment: quantity } }
		});
		await newNotif(userId, NotificationType.DEVOURER_SEEDS_GATHERED, JSON.stringify({ amount: quantity }), tx);
	}
	return quantity;
}

export async function settleDevourerCutoff(placeId: PlaceEnum, cutoff: Date) {
	if (!DEVOURER_PLACES.includes(placeId) || cutoff.getTime() % utcDayMs !== 0)
		throw new Error('Invalid Devourer cutoff');
	for (let attempt = 0; attempt < 3; attempt++) {
		const anticipated = await ownerAtCutoff(prisma, placeId, cutoff);
		const outcome = await prisma.$transaction(
			async tx => {
				if (anticipated?.ownerId) await lockUserGameplayTransaction(tx, anticipated.ownerId);
				await lockDevourerTerritoryTx(tx, placeId);
				// Explicit ISO UTC avoids driver conversions through the session's local timezone.
				const cutoffIso = cutoff.toISOString();
				const [existing] = await tx.$queryRaw<{ quantity: number }[]>`
					SELECT "quantity" FROM "devourer_seed_settlement"
					WHERE "placeId" = ${placeId} AND "cutoff" = ${cutoffIso}::timestamptz
				`;
				if (existing) return { kind: 'already-settled', quantity: existing.quantity } as const;
				const owner = await ownerAtCutoff(tx, placeId, cutoff);
				if (!owner) return { kind: 'unverified' } as const;
				if (owner.ownerId !== anticipated?.ownerId) return null;
				const quantity = owner.ownerId ? await grantSeeds(tx, owner.ownerId) : 0;
				await tx.$executeRaw`
					INSERT INTO "devourer_seed_settlement" ("placeId", "cutoff", "ownershipId", "quantity")
					VALUES (${placeId}, ${cutoffIso}::timestamptz, ${owner.id}, ${quantity})
				`;
				return { kind: 'settled', quantity } as const;
			},
			{ timeout: 30_000 }
		);
		if (outcome) return outcome;
	}
	throw new Error('Devourer owner changed during settlement. The cutoff is safe to retry.');
}

export async function settleDueDevourerCutoffs() {
	// Never generate a cutoff before the first observation of its territory.
	const due = await prisma.$queryRaw<{ placeId: PlaceEnum; utcDay: string }[]>`
		WITH first_evidence AS (
			SELECT "placeId", date_trunc('day', min("effectiveAt") AT TIME ZONE 'UTC') + interval '1 day' AS "firstDay"
			FROM "devourer_ownership_event"
			GROUP BY "placeId"
		)
		SELECT "placeId", to_char(cycle.utc_day, 'YYYY-MM-DD') AS "utcDay"
		FROM first_evidence
		CROSS JOIN LATERAL generate_series(
			"firstDay", devourer_utc_now() AT TIME ZONE 'UTC', interval '1 day'
		) AS cycle(utc_day)
		WHERE NOT EXISTS (
			SELECT 1 FROM "devourer_seed_settlement" AS settled
			WHERE settled."placeId" = first_evidence."placeId"
			  AND settled."cutoff" = cycle.utc_day AT TIME ZONE 'UTC'
		)
		ORDER BY cycle.utc_day, "placeId"
	`;
	for (const { placeId, utcDay } of due) await settleDevourerCutoff(placeId, new Date(utcDay + 'T00:00:00Z'));
}

export async function resetDevourerAttacksOnce() {
	await prisma.$transaction(async tx => {
		const acquired = await tx.$executeRaw`
			INSERT INTO "devourer_attack_reset" ("cutoff")
			SELECT date_trunc('day', devourer_utc_now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
			ON CONFLICT ("cutoff") DO NOTHING
		`;
		if (acquired === 1) await tx.user.updateMany({ data: { devourerAttacksLeft: 3 } });
	});
}
