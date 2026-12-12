import {
	CLAN_HISTORY_PAGE_SIZE,
	type ClanHistoryEntry,
	type ClanHistoryPage
} from '@dinorpg/core/models/clan/clanHistory.js';
import type { ClanHistoryType } from '@dinorpg/core/models/enums/ClanHistoryType.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { prisma } from '../../prisma.js';
import { isMember } from '../Controller/isMember.controller.js';

interface HistoryKey {
	kind: ClanHistoryEntry['kind'];
	id: number;
}

const lossSchema = z.object({
	id: z.number().int().positive(),
	side: z.enum(['left', 'right']),
	x: z.number().int().nonnegative(),
	y: z.number().int().nonnegative(),
	lost: z.number().int().nonnegative(),
	dead: z.boolean()
});

const battleClans = {
	leftClan: { select: { name: true } },
	rightClan: { select: { name: true } }
} as const;

export async function getClanHistory(req: FastifyRequest, reply: FastifyReply) {
	const { clanId, page } = req.params as { clanId: number; page: number };
	if (!(await isMember(req.user.id, clanId))) {
		throw new ExpectedError('Access denied', { statusCode: 403 });
	}

	const result = await prisma.$transaction(
		async (tx): Promise<ClanHistoryPage> => {
			const [{ keys, count }] = await tx.$queryRaw<[{ keys: HistoryKey[]; count: number }]>`
			WITH entries AS (
				SELECT 'member' AS kind, h.id, h.date AT TIME ZONE 'UTC' AS occurred
				FROM public."ClanHistory" h WHERE h."clanId" = ${clanId}
				UNION ALL
				SELECT 'fight', f.id, f."createdAt"
				FROM public."ClanBattleFight" f
				JOIN public."ClanBattle" b ON b.id = f."battleId"
				WHERE b."leftClanId" = ${clanId} OR b."rightClanId" = ${clanId}
				UNION ALL
				SELECT 'result', b.id, b."finishedAt"
				FROM public."ClanBattle" b
				WHERE (b."leftClanId" = ${clanId} OR b."rightClanId" = ${clanId}) AND b."finishedAt" IS NOT NULL
			), page_keys AS (
				SELECT kind, id, occurred FROM entries
				ORDER BY occurred DESC, kind, id DESC
				LIMIT ${CLAN_HISTORY_PAGE_SIZE} OFFSET ${(page - 1) * CLAN_HISTORY_PAGE_SIZE}
			)
			SELECT (SELECT count(*)::int FROM entries) AS count,
				COALESCE(jsonb_agg(jsonb_build_object('kind', kind, 'id', id) ORDER BY occurred DESC, kind, id DESC), '[]') AS keys
			FROM page_keys
		`;
			const ids = (kind: HistoryKey['kind']) => keys.filter(key => key.kind === kind).map(key => key.id);
			const [members, fights, battles] = await Promise.all([
				tx.clanHistory.findMany({
					where: { id: { in: ids('member') } },
					select: {
						id: true,
						clanId: true,
						date: true,
						type: true,
						authorMessage: true,
						authorId: true,
						author: { select: { name: true, leaderOf: { select: { id: true } } } }
					}
				}),
				tx.clanBattleFight.findMany({
					where: { id: { in: ids('fight') } },
					select: {
						id: true,
						battleId: true,
						createdAt: true,
						attacker: true,
						defender: true,
						attackerWon: true,
						fighters: true,
						x: true,
						y: true,
						losses: true,
						battle: { select: battleClans }
					}
				}),
				tx.clanBattle.findMany({
					where: { id: { in: ids('result') } },
					select: { id: true, finishedAt: true, leftScore: true, rightScore: true, ...battleClans }
				})
			]);
			const parsedFights = fights.map(fight => ({
				...fight,
				losses: Array.isArray(fight.losses)
					? fight.losses.flatMap(value => {
							const parsed = lossSchema.safeParse(value);
							return parsed.success ? [parsed.data] : [];
						})
					: []
			}));
			const unitIds = [...new Set(parsedFights.flatMap(fight => fight.losses.map(loss => loss.id)))];
			const units = await tx.clanBattleDinoz.findMany({
				where: { id: { in: unitIds } },
				select: { id: true, battleId: true, dinoz: { select: { name: true } } }
			});
			const unitsById = new Map(units.map(unit => [unit.id, unit]));
			const entries = new Map<string, ClanHistoryEntry>();
			for (const row of members)
				entries.set(`member:${row.id}`, { ...row, kind: 'member', type: row.type as ClanHistoryType });
			for (const { battle, createdAt, losses, ...fight } of parsedFights) {
				entries.set(`fight:${fight.id}`, {
					...fight,
					kind: 'fight',
					date: createdAt,
					leftClan: battle.leftClan.name,
					rightClan: battle.rightClan.name,
					losses: losses.map(loss => {
						const unit = unitsById.get(loss.id);
						return { ...loss, name: unit?.battleId === fight.battleId ? unit.dinoz.name : null };
					})
				});
			}
			for (const battle of battles) {
				if (!battle.finishedAt) continue;
				entries.set(`result:${battle.id}`, {
					id: battle.id,
					kind: 'result',
					date: battle.finishedAt,
					battleId: battle.id,
					leftClan: battle.leftClan.name,
					rightClan: battle.rightClan.name,
					leftScore: battle.leftScore,
					rightScore: battle.rightScore
				});
			}
			return { count, history: keys.flatMap(({ kind, id }) => entries.get(`${kind}:${id}`) ?? []) };
		},
		{ isolationLevel: 'RepeatableRead' }
	);

	return reply.header('Cache-Control', 'private, no-store').send(result);
}
