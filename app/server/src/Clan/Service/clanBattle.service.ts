import {
	CLAN_BATTLE_DURATION_MS,
	CLAN_BATTLE_ENTRY_MOVES,
	CLAN_BATTLE_HEIGHT,
	CLAN_BATTLE_MAX_DINOZ_PER_CLAN,
	CLAN_BATTLE_MAX_DINOZ_PER_PLAYER,
	CLAN_BATTLE_MAX_MOVES,
	CLAN_BATTLE_MOVE_INTERVAL_MS,
	CLAN_BATTLE_SCORE_INTERVAL_MS,
	CLAN_BATTLE_WIDTH,
	CLAN_CHAMPIONSHIP_MAX_DINOZ_LEVEL,
	type ClanBattleCandidate,
	type ClanBattleLoss,
	type ClanBattleMoveResponse,
	type ClanBattleObstacle,
	type ClanBattleReplay,
	type ClanBattleReplayEvent,
	type ClanBattleSide,
	type ClanBattleStatus,
	type ClanBattleSummary,
	type ClanBattleTheme,
	type ClanBattleView,
	canLeaveClanBattle,
	clanBattleMoves,
	clanBattleScoreLines,
	dueClanBattleScoreCounts,
	generateClanBattleBoard,
	pickClanBattleEntryCell,
	pickClanBattlePlace,
	resolveClanBattleMove
} from '@dinorpg/core/models/clan/clanBattle.js';
import { CLAN_EGG_ITEM_IDS, isClanEggRank, rollClanEggDrop } from '@dinorpg/core/models/clan/clanEgg.js';
import { ItemType } from '@dinorpg/core/models/enums/ItemType.js';
import { FightOutcome } from '@dinorpg/core/models/fight/fightResult.js';
import { Item, itemList } from '@dinorpg/core/models/items/itemList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { DinozState } from '../../../../prisma/client.js';
import type { ClanBattle, Prisma } from '../../../../prisma/index.js';
import { calculateFightBetweenPlayers } from '../../Fight/Service/fight.service.js';
import { addItemToInventory } from '../../Inventory/Controller/addItem.controller.js';
import { dischargeDinozScale } from '../../Inventory/Controller/dischargeDinozScale.controller.js';
import { removeItemFromDinoz } from '../../Inventory/Controller/removeItemFromDinoz.controller.js';
import { prisma } from '../../prisma.js';
import { lockUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import { CLAN_BATTLE_RULES } from '../../utils/fight/fight.mapper.js';
import {
	clanBattleDinozSchema,
	clanBattleMoveSchema,
	clanBattleParamsSchema,
	createClanBattleSchema
} from '../Schema/clanBattle.schema.js';
import { clanIdParamSchema } from '../Schema/clan.schema.js';

export const CLAN_BATTLE_JOB_KEY = 'clan-battle-count';

type Tx = Prisma.TransactionClient;
type Reader = Pick<
	Tx,
	'clan' | 'clanBattleDinoz' | 'clanBattleEvent' | 'clanBattleFight' | 'clanChampionshipMatch' | 'user'
>;

/** Championship battles only take Dinoz up to a set level; other battles take any. */
async function maxLevelOf(db: Pick<Tx, 'clanChampionshipMatch'>, battleId: number): Promise<number | null> {
	const match = await db.clanChampionshipMatch.findUnique({ where: { battleId }, select: { id: true } });
	return match ? CLAN_CHAMPIONSHIP_MAX_DINOZ_LEVEL : null;
}

const TRANSACTION = { maxWait: 5_000, timeout: 30_000 };
const UNAVAILABLE_STATES: DinozState[] = [
	DinozState.frozen,
	DinozState.sacrificed,
	DinozState.selling,
	DinozState.clinic,
	DinozState.unfreezing
];
const FIGHTER = {
	items: true,
	skills: { where: { state: { equals: true } } },
	status: true,
	catches: true,
	user: { select: { id: true, name: true, cooker: true } }
} as const;

function statusOf(battle: Pick<ClanBattle, 'startAt' | 'endAt' | 'finishedAt'>, now: Date): ClanBattleStatus {
	if (battle.finishedAt || now >= battle.endAt) return 'finished';
	return now < battle.startAt ? 'scheduled' : 'active';
}

function sideOf(
	battle: Pick<ClanBattle, 'leftClanId' | 'rightClanId'>,
	clanId: number | null | undefined
): ClanBattleSide | null {
	if (clanId === battle.leftClanId) return 'left';
	return clanId === battle.rightClanId ? 'right' : null;
}

const logEvent = (tx: Tx, battleId: number, type: string, data: Prisma.InputJsonObject) =>
	tx.clanBattleEvent.create({ data: { battleId, type, data } });

/**
 * Brings a battle up to date under its row lock: fallen Dinoz leave the board, the score
 * counts that fell due are added, and the battle is closed once its time is over. Every
 * change to a battle starts here, so two requests never work on the same board at once.
 */
async function settleClanBattle(tx: Tx, battleId: number, now: Date): Promise<ClanBattle> {
	await tx.$queryRaw`SELECT "id" FROM "ClanBattle" WHERE "id" = ${battleId} FOR UPDATE`;
	const battle = await tx.clanBattle.findUnique({ where: { id: battleId } });
	if (!battle) throw new ExpectedError('clanBattle.notFound');
	if (battle.finishedAt || now < battle.startAt) return battle;

	// A Dinoz can lose its last life points away from the board.
	const fallen = await tx.clanBattleDinoz.findMany({
		where: { battleId, state: 'active', dinoz: { life: { lte: 0 } } },
		select: { id: true }
	});
	if (fallen.length > 0) {
		const ids = fallen.map(row => row.id);
		await tx.clanBattleDinoz.updateMany({ where: { id: { in: ids } }, data: { state: 'dead' } });
		await logEvent(tx, battleId, 'dead', { units: ids });
	}

	const counts = dueClanBattleScoreCounts(battle.lastCountAt, now, battle.endAt);
	const ended = now >= battle.endAt;
	if (counts === 0 && !ended) return battle;

	const units = await tx.clanBattleDinoz.findMany({
		where: { battleId, state: 'active' },
		select: { id: true, side: true, x: true, y: true }
	});
	const lines = clanBattleScoreLines(units);
	if (counts > 0) await logEvent(tx, battleId, 'count', { counts, left: lines.left, right: lines.right });
	if (ended) await awardClanEggs(tx, battleId);
	return tx.clanBattle.update({
		where: { id: battleId },
		data: {
			leftScore: { increment: lines.left * counts },
			rightScore: { increment: lines.right * counts },
			lastCountAt: new Date(battle.lastCountAt.getTime() + counts * CLAN_BATTLE_SCORE_INTERVAL_MS),
			...(ended ? { finishedAt: battle.endAt } : {})
		}
	});
}

/**
 * When a championship battle ends, every player who fought in it (one or more Dinoz on the
 * board at some point) has a 40 % chance of an egg, whose rank is drawn at once. The egg goes
 * straight to the inventory; a player who already holds the most of that egg gets none.
 */
async function awardClanEggs(tx: Tx, battleId: number) {
	const match = await tx.clanChampionshipMatch.findUnique({ where: { battleId }, select: { id: true } });
	if (!match) return;
	const rows = await tx.clanBattleDinoz.findMany({ where: { battleId }, select: { dinoz: { select: { userId: true } } } });
	for (const userId of new Set(rows.map(row => row.dinoz.userId))) {
		const rank = rollClanEggDrop();
		if (!rank) continue;
		const item = Object.values(itemList).find(entry => entry.itemId === CLAN_EGG_ITEM_IDS[rank]);
		if (!item) continue;
		const held = await tx.userItems.findUnique({
			where: { itemId_userId: { itemId: item.itemId, userId } },
			select: { quantity: true }
		});
		if ((held?.quantity ?? 0) >= item.maxQuantity) continue;
		await addItemToInventory(userId, item.itemId, 1, tx);
		await logEvent(tx, battleId, 'egg', { userId, rank, itemId: item.itemId });
	}
}

function assertOpen(battle: ClanBattle, now: Date) {
	const status = statusOf(battle, now);
	if (status === 'scheduled') throw new ExpectedError('clanBattle.notStarted');
	if (status === 'finished') throw new ExpectedError('clanBattle.finished');
}

async function buildView(db: Reader, battle: ClanBattle, viewerId: string, now: Date): Promise<ClanBattleView> {
	const [clans, rows, fights, viewer, egg, maxLevel] = await Promise.all([
		db.clan.findMany({
			where: { id: { in: [battle.leftClanId, battle.rightClanId] } },
			select: { id: true, name: true }
		}),
		db.clanBattleDinoz.findMany({
			where: { battleId: battle.id, state: 'active' },
			orderBy: { id: 'asc' },
			include: {
				dinoz: {
					select: {
						id: true,
						name: true,
						display: true,
						level: true,
						life: true,
						maxLife: true,
						clanEggRank: true,
						userId: true,
						user: { select: { name: true } }
					}
				}
			}
		}),
		db.clanBattleFight.findMany({ where: { battleId: battle.id }, orderBy: { id: 'desc' }, take: 20 }),
		db.user.findUnique({
			where: { id: viewerId },
			select: {
				clanId: true,
				dinoz: {
					orderBy: { id: 'asc' },
					select: {
						id: true,
						name: true,
						display: true,
						level: true,
						life: true,
						maxLife: true,
						clanEggRank: true,
						state: true,
						placeId: true,
						clanBattles: { where: { battleId: battle.id }, select: { state: true } }
					}
				}
			}
		}),
		battle.finishedAt
			? db.clanBattleEvent.findFirst({
					where: { battleId: battle.id, type: 'egg', data: { path: ['userId'], equals: viewerId } },
					select: { data: true }
				})
			: null,
		maxLevelOf(db, battle.id)
	]);
	const eggRank = (egg?.data as { rank?: unknown } | undefined)?.rank;

	const status = statusOf(battle, now);
	const lines = clanBattleScoreLines(rows);
	const clanView = (side: ClanBattleSide) => {
		const clanId = side === 'left' ? battle.leftClanId : battle.rightClanId;
		return {
			clanId,
			name: clans.find(clan => clan.id === clanId)?.name ?? '',
			score: side === 'left' ? battle.leftScore : battle.rightScore,
			line: lines[side],
			dinoz: rows.filter(row => row.side === side).length
		};
	};

	const side = sideOf(battle, viewer?.clanId);
	const candidates: ClanBattleCandidate[] = [];
	if (side && viewer) {
		for (const dinoz of viewer.dinoz) {
			const entry = dinoz.clanBattles[0]?.state;
			if (entry === 'active') continue;
			let blocked: ClanBattleCandidate['blocked'];
			if (entry === 'dead') blocked = 'fallen';
			else if (dinoz.life <= 0) blocked = 'dead';
			else if (dinoz.state && UNAVAILABLE_STATES.includes(dinoz.state)) blocked = 'busy';
			else if (maxLevel !== null && dinoz.level > maxLevel) blocked = 'level';
			else if (dinoz.placeId !== battle.placeId) blocked = 'elsewhere';
			candidates.push({
				dinozId: dinoz.id,
				name: dinoz.name,
				display: dinoz.display,
				level: dinoz.level,
				life: dinoz.life,
				maxLife: dinoz.maxLife,
				...(isClanEggRank(dinoz.clanEggRank) ? { clanEggRank: dinoz.clanEggRank } : {}),
				...(blocked ? { blocked } : {})
			});
		}
	}

	const nextCount = battle.lastCountAt.getTime() + CLAN_BATTLE_SCORE_INTERVAL_MS;
	return {
		id: battle.id,
		status,
		width: CLAN_BATTLE_WIDTH,
		height: CLAN_BATTLE_HEIGHT,
		placeId: battle.placeId,
		theme: battle.theme as ClanBattleTheme,
		obstacles: battle.obstacles as unknown as ClanBattleObstacle[],
		left: clanView('left'),
		right: clanView('right'),
		startAt: battle.startAt.toISOString(),
		endAt: battle.endAt.toISOString(),
		nextCountAt: status === 'active' ? new Date(Math.min(nextCount, battle.endAt.getTime())).toISOString() : null,
		serverTime: now.toISOString(),
		dinoz: rows.map(row => {
			const own = row.dinoz.userId === viewerId;
			const held = own ? clanBattleMoves(row.moves, row.movesSince, now) : undefined;
			return {
				id: row.id,
				side: row.side,
				x: row.x,
				y: row.y,
				dinozId: row.dinoz.id,
				name: row.dinoz.name,
				display: row.dinoz.display,
				level: row.dinoz.level,
				life: row.dinoz.life,
				maxLife: row.dinoz.maxLife,
				...(isClanEggRank(row.dinoz.clanEggRank) ? { clanEggRank: row.dinoz.clanEggRank } : {}),
				userId: row.dinoz.userId,
				userName: row.dinoz.user.name,
				...(held
					? {
							moves: held.moves,
							nextMoveAt:
								held.moves >= CLAN_BATTLE_MAX_MOVES
									? null
									: new Date(held.since.getTime() + CLAN_BATTLE_MOVE_INTERVAL_MS).toISOString()
						}
					: {})
			};
		}),
		fights: fights.map(fight => ({
			id: fight.id,
			archiveId: fight.archiveId,
			at: fight.createdAt.toISOString(),
			x: fight.x,
			y: fight.y,
			attackerSide: fight.attackerSide,
			attackerWon: fight.attackerWon,
			attacker: fight.attacker,
			defender: fight.defender,
			fighters: fight.fighters,
			losses: fight.losses as unknown as ClanBattleLoss[]
		})),
		viewer: {
			side,
			candidates,
			slotsLeft: side
				? Math.max(0, CLAN_BATTLE_MAX_DINOZ_PER_PLAYER - rows.filter(row => row.dinoz.userId === viewerId).length)
				: 0,
			maxLevel,
			egg: isClanEggRank(eggRank) ? eggRank : null
		}
	};
}

export async function getClanBattle(req: FastifyRequest, reply: FastifyReply) {
	const { battleId } = clanBattleParamsSchema.parse(req.params);
	const battle = await prisma.clanBattle.findUnique({ where: { id: battleId } });
	if (!battle) throw new ExpectedError('clanBattle.notFound');
	reply.header('Cache-Control', 'private, no-store');
	return reply.send(await buildView(prisma, battle, req.user.id, new Date()));
}

/**
 * The whole battle, step by step, once it is over: the board, every Dinoz that took part and
 * every recorded happening in order. A battle whose time ran out is closed first, so its last
 * score count is part of the replay.
 */
export async function getClanBattleReplay(req: FastifyRequest, reply: FastifyReply) {
	const { battleId } = clanBattleParamsSchema.parse(req.params);
	const now = new Date();
	let battle = await prisma.clanBattle.findUnique({ where: { id: battleId } });
	if (!battle) throw new ExpectedError('clanBattle.notFound');
	if (statusOf(battle, now) !== 'finished') throw new ExpectedError('clanBattle.replayNotYet');
	if (!battle.finishedAt) battle = await prisma.$transaction(tx => settleClanBattle(tx, battleId, now), TRANSACTION);

	const [clans, rows, records, fights] = await Promise.all([
		prisma.clan.findMany({ where: { id: { in: [battle.leftClanId, battle.rightClanId] } }, select: { id: true, name: true } }),
		prisma.clanBattleDinoz.findMany({
			where: { battleId },
			orderBy: { id: 'asc' },
			include: { dinoz: { select: { id: true, name: true, display: true, maxLife: true, user: { select: { name: true } } } } }
		}),
		prisma.clanBattleEvent.findMany({ where: { battleId, type: { not: 'egg' } }, orderBy: { id: 'asc' } }),
		prisma.clanBattleFight.findMany({ where: { battleId }, select: { id: true, attackerWon: true } })
	]);
	const won = new Map(fights.map(fight => [fight.id, fight.attackerWon]));
	const events: ClanBattleReplayEvent[] = [];
	for (const record of records) {
		const data = record.data as Record<string, unknown>;
		const head = { id: record.id, at: record.createdAt.toISOString() };
		switch (record.type) {
			case 'join':
			case 'move':
			case 'leave':
			case 'dead':
			case 'count':
				events.push({ ...head, ...data, type: record.type } as ClanBattleReplayEvent);
				break;
			case 'fight':
				events.push({
					...head,
					type: 'fight',
					unit: data.unit as number,
					target: data.target as number,
					archiveId: data.archiveId as string,
					attackerWon: won.get(data.fight as number) ?? false,
					losses: (data.losses as ClanBattleLoss[] | undefined) ?? [],
					dead: (data.dead as number[]) ?? [],
					...(typeof data.x === 'number' && typeof data.y === 'number' ? { x: data.x, y: data.y } : {})
				});
				break;
		}
	}
	const clanOf = (clanId: number) => ({ clanId, name: clans.find(clan => clan.id === clanId)?.name ?? '' });
	const replay: ClanBattleReplay = {
		id: battle.id,
		width: CLAN_BATTLE_WIDTH,
		height: CLAN_BATTLE_HEIGHT,
		placeId: battle.placeId,
		theme: battle.theme as ClanBattleTheme,
		obstacles: battle.obstacles as unknown as ClanBattleObstacle[],
		left: clanOf(battle.leftClanId),
		right: clanOf(battle.rightClanId),
		startAt: battle.startAt.toISOString(),
		endAt: battle.endAt.toISOString(),
		units: rows.map(row => ({
			id: row.id,
			side: row.side,
			dinozId: row.dinoz.id,
			name: row.dinoz.name,
			display: row.dinoz.display,
			maxLife: row.dinoz.maxLife,
			userName: row.dinoz.user.name
		})),
		events
	};
	// A finished battle never changes again.
	reply.header('Cache-Control', 'private, max-age=300');
	return reply.send(replay);
}

export async function getClanBattles(req: FastifyRequest, reply: FastifyReply) {
	const { clanId } = clanIdParamSchema.parse(req.params);
	const now = new Date();
	const battles = await prisma.clanBattle.findMany({
		where: { OR: [{ leftClanId: clanId }, { rightClanId: clanId }] },
		orderBy: { id: 'desc' },
		take: 20,
		include: { leftClan: { select: { name: true } }, rightClan: { select: { name: true } } }
	});
	const summaries: ClanBattleSummary[] = battles.map(battle => ({
		id: battle.id,
		status: statusOf(battle, now),
		placeId: battle.placeId,
		left: { clanId: battle.leftClanId, name: battle.leftClan.name, score: battle.leftScore },
		right: { clanId: battle.rightClanId, name: battle.rightClan.name, score: battle.rightScore },
		startAt: battle.startAt.toISOString(),
		endAt: battle.endAt.toISOString()
	}));
	return reply.send({ battles: summaries });
}

/** Sends a Dinoz onto the board: a random empty cell of its clan's first column. */
export async function joinClanBattle(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const { battleId } = clanBattleParamsSchema.parse(req.params);
	const { dinozId } = clanBattleDinozSchema.parse(req.body);
	const now = new Date();

	const view = await prisma.$transaction(async tx => {
		const battle = await settleClanBattle(tx, battleId, now);
		assertOpen(battle, now);
		await lockUserGameplayTransaction(tx, userId);

		const user = await tx.user.findUnique({ where: { id: userId }, select: { clanId: true } });
		const side = sideOf(battle, user?.clanId);
		if (!side) throw new ExpectedError('clanBattle.notYourBattle');

		const dinoz = await tx.dinoz.findFirst({
			where: { id: dinozId, userId },
			select: { id: true, life: true, state: true, placeId: true, level: true }
		});
		if (!dinoz) throw new ExpectedError('dinozNotFound', { params: { dinozId } });
		if (dinoz.life <= 0) throw new ExpectedError('clanBattle.dinozDead');
		if (dinoz.state && UNAVAILABLE_STATES.includes(dinoz.state)) throw new ExpectedError('clanBattle.dinozBusy');
		const maxLevel = await maxLevelOf(tx, battleId);
		if (maxLevel !== null && dinoz.level > maxLevel) {
			throw new ExpectedError('clanBattle.level', { params: { level: maxLevel } });
		}
		if (dinoz.placeId !== battle.placeId) throw new ExpectedError('clanBattle.elsewhere');

		const rows = await tx.clanBattleDinoz.findMany({
			where: { battleId },
			include: { dinoz: { select: { userId: true } } }
		});
		const existing = rows.find(row => row.dinozId === dinozId);
		if (existing?.state === 'active') throw new ExpectedError('clanBattle.alreadyIn');
		if (existing?.state === 'dead') throw new ExpectedError('clanBattle.fallen');

		const active = rows.filter(row => row.state === 'active');
		if (active.filter(row => row.dinoz.userId === userId).length >= CLAN_BATTLE_MAX_DINOZ_PER_PLAYER) {
			throw new ExpectedError('clanBattle.playerLimit');
		}
		if (active.filter(row => row.side === side).length >= CLAN_BATTLE_MAX_DINOZ_PER_CLAN) {
			throw new ExpectedError('clanBattle.clanLimit');
		}
		const cell = pickClanBattleEntryCell(side, active, Math.random);
		if (!cell) throw new ExpectedError('clanBattle.entryFull');

		// A Dinoz coming back keeps the moves it had: leaving and re-entering refills nothing.
		const held = existing ? clanBattleMoves(existing.moves, existing.movesSince, now) : undefined;
		const data = {
			side,
			...cell,
			moves: held?.moves ?? CLAN_BATTLE_ENTRY_MOVES,
			movesSince: held?.since ?? now,
			state: 'active' as const
		};
		const row = existing
			? await tx.clanBattleDinoz.update({ where: { id: existing.id }, data })
			: await tx.clanBattleDinoz.create({ data: { battleId, dinozId, ...data } });
		await logEvent(tx, battleId, 'join', { unit: row.id, dinozId, side, ...cell });
		return buildView(tx, battle, userId, now);
	}, TRANSACTION);
	return reply.send(view);
}

/**
 * A Dinoz on the board of a clan battle stays at the battle's place until the battle is over,
 * it falls or it withdraws from its clan's first column: it cannot travel on the map meanwhile.
 */
export async function assertNotInClanBattle(dinozIds: number[], db: Pick<Tx, 'clanBattleDinoz'> = prisma) {
	if (dinozIds.length === 0) return;
	const now = new Date();
	const engaged = await db.clanBattleDinoz.findFirst({
		where: {
			dinozId: { in: dinozIds },
			state: 'active',
			dinoz: { life: { gt: 0 } },
			battle: { finishedAt: null, endAt: { gt: now } }
		},
		select: { id: true }
	});
	if (engaged) throw new ExpectedError('clanBattle.cannotTravel');
}

/**
 * A Dinoz that entered a championship battle cannot level up until that battle is over, even if it
 * withdrew or fell meanwhile: the level cap must hold for the whole battle.
 */
export async function isInChampionshipBattle(dinozId: number, db: Pick<Tx, 'clanBattleDinoz'> = prisma) {
	const engaged = await db.clanBattleDinoz.findFirst({
		where: {
			dinozId,
			battle: { finishedAt: null, endAt: { gt: new Date() }, championshipMatch: { isNot: null } }
		},
		select: { id: true }
	});
	return engaged !== null;
}

export async function assertCanLevelUpInChampionship(dinozId: number) {
	if (await isInChampionshipBattle(dinozId)) throw new ExpectedError('clanBattle.noLevelUp');
}

/** Takes a Dinoz off the board. Only possible from its clan's first column. */
export async function leaveClanBattle(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const { battleId } = clanBattleParamsSchema.parse(req.params);
	const { dinozId } = clanBattleDinozSchema.parse(req.body);
	const now = new Date();

	const view = await prisma.$transaction(async tx => {
		const battle = await settleClanBattle(tx, battleId, now);
		assertOpen(battle, now);
		const row = await tx.clanBattleDinoz.findFirst({
			where: { battleId, dinozId, state: 'active', dinoz: { userId } }
		});
		if (!row) throw new ExpectedError('clanBattle.notOnBoard');
		if (!canLeaveClanBattle(row)) throw new ExpectedError('clanBattle.leaveFromEntry');
		const held = clanBattleMoves(row.moves, row.movesSince, now);
		await tx.clanBattleDinoz.update({
			where: { id: row.id },
			data: { state: 'left', moves: held.moves, movesSince: held.since }
		});
		await logEvent(tx, battleId, 'leave', { unit: row.id });
		return buildView(tx, battle, userId, now);
	}, TRANSACTION);
	return reply.send(view);
}

/** Moves a Dinoz one cell. Stepping onto an opposing Dinoz starts a fight. */
export async function moveClanBattle(req: FastifyRequest, reply: FastifyReply) {
	const userId = req.user.id;
	const { battleId } = clanBattleParamsSchema.parse(req.params);
	const { dinozId, x, y } = clanBattleMoveSchema.parse(req.body);
	const now = new Date();

	const response = await prisma.$transaction(async (tx): Promise<ClanBattleMoveResponse> => {
		const battle = await settleClanBattle(tx, battleId, now);
		assertOpen(battle, now);

		const rows = await tx.clanBattleDinoz.findMany({
			where: { battleId, state: 'active' },
			include: { dinoz: { select: { userId: true, name: true, placeId: true } } }
		});
		const mine = rows.find(row => row.dinozId === dinozId);
		if (!mine || mine.dinoz.userId !== userId) throw new ExpectedError('clanBattle.notOnBoard');
		if (mine.dinoz.placeId !== battle.placeId) throw new ExpectedError('clanBattle.elsewhere');
		const held = clanBattleMoves(mine.moves, mine.movesSince, now);
		if (held.moves < 1) throw new ExpectedError('clanBattle.noMoves');
		const spent = { moves: held.moves - 1, movesSince: held.since };

		const move = resolveClanBattleMove(battle.obstacles as unknown as ClanBattleObstacle[], rows, mine, { x, y });
		if (move.type === 'blocked') throw new ExpectedError(`clanBattle.${move.reason}`);
		if (move.type === 'move') {
			await tx.clanBattleDinoz.update({ where: { id: mine.id }, data: { ...move.to, ...spent } });
			await logEvent(tx, battleId, 'move', { unit: mine.id, ...move.to });
			return { battle: await buildView(tx, battle, userId, now) };
		}

		const rowOf = (id: number) => rows.find(row => row.id === id)!;
		const target = rowOf(move.target);
		const sides = { attackers: move.attackers.map(rowOf), defenders: move.defenders.map(rowOf) };
		// The fight changes the life of other players' Dinoz: take every account, in one order.
		const accounts = [...new Set([...sides.attackers, ...sides.defenders].map(row => row.dinoz.userId))].sort();
		for (const account of accounts) await lockUserGameplayTransaction(tx, account);

		const fighters = await tx.dinoz.findMany({
			where: { id: { in: [...sides.attackers, ...sides.defenders].map(row => row.dinozId) } },
			include: FIGHTER
		});
		// Each Dinoz brings what it already spent of its once-per-war egg gains.
		const team = (members: typeof rows) =>
			members.flatMap(row =>
				fighters
					.filter(dinoz => dinoz.id === row.dinozId && dinoz.life > 0)
					.map(dinoz => ({ ...dinoz, clanWarUse: { revive: row.reviveUsed, shield: row.shieldUsed } }))
			);
		const attackers = team(sides.attackers);
		const defenders = team(sides.defenders);
		if (attackers[0]?.id !== mine.dinozId) throw new ExpectedError('clanBattle.dinozDead');
		if (defenders[0]?.id !== target.dinozId) throw new ExpectedError('clanBattle.retry');

		const fight = calculateFightBetweenPlayers(
			CLAN_BATTLE_RULES,
			attackers,
			attackers[0].user.cooker,
			defenders,
			defenders[0].user.cooker,
			battle.placeId
		);
		const attackerWon = fight.outcome === FightOutcome.AttackerWin;

		const dead = new Set<number>();
		const losses: ClanBattleLoss[] = [];
		for (const fighter of [...fight.attackers, ...fight.defenders]) {
			const dinoz = fighters.find(candidate => candidate.id === fighter.dinozId);
			if (!dinoz) continue;
			const row = rows.find(candidate => candidate.dinozId === dinoz.id);
			if (row && fighter.clanPerksUsed) {
				await tx.clanBattleDinoz.update({
					where: { id: row.id },
					data: {
						...(fighter.clanPerksUsed.revive ? { reviveUsed: true } : {}),
						...(fighter.clanPerksUsed.shield ? { shieldUsed: true } : {})
					}
				});
			}
			if (row) {
				losses.push({
					id: row.id,
					side: row.side,
					x: row.x,
					y: row.y,
					lost: Math.min(fighter.hpLost, dinoz.life),
					dead: dinoz.life - fighter.hpLost <= 0
				});
			}
			if (fighter.hpLost > 0) {
				await tx.dinoz.update({ where: { id: dinoz.id }, data: { life: { decrement: fighter.hpLost } } });
			}
			if (dinoz.life - fighter.hpLost <= 0) dead.add(dinoz.id);
			for (const itemUsed of fighter.itemsUsed) {
				if (itemList[itemUsed].itemType === ItemType.CLASSIC) await removeItemFromDinoz(dinoz.id, itemUsed, tx);
				if (itemUsed === Item.SCALE) await dischargeDinozScale(dinoz.id, tx);
			}
		}

		// A Dinoz that dies leaves the battle for good.
		const deadRows = rows.filter(row => dead.has(row.dinozId));
		if (deadRows.length > 0) {
			await tx.clanBattleDinoz.updateMany({
				where: { id: { in: deadRows.map(row => row.id) } },
				data: { state: 'dead' }
			});
		}
		// The attacker takes the cell it fought for, if it is still standing and the cell is now empty.
		const advances = !dead.has(mine.dinozId) && dead.has(target.dinozId);
		if (!dead.has(mine.dinozId)) {
			await tx.clanBattleDinoz.update({
				where: { id: mine.id },
				data: { ...spent, ...(advances ? { x: target.x, y: target.y } : {}) }
			});
		}

		const archive = await tx.fightArchive.create({
			data: {
				fighters: JSON.stringify(
					fight.fighters.map(f => ({
						id: f.id,
						type: f.type,
						name: f.name,
						display: f.display,
						attacker: f.attacker,
						maxHp: f.maxHp,
						startingHp: f.startingHp,
						energy: f.energy,
						maxEnergy: f.maxEnergy,
						energyRecovery: f.energyRecovery,
						dark: f.dark,
						size: f.size,
						entrance: f.entrance
					}))
				),
				steps: JSON.stringify(fight.steps),
				seed: fight.seed,
				result: attackerWon,
				user: { connect: { id: userId } },
				leftUser: { connect: { id: userId } },
				rightUser: { connect: { id: target.dinoz.userId } },
				metadata: JSON.stringify({ placeId: battle.placeId, clanBattleId: battleId })
			}
		});
		const record = await tx.clanBattleFight.create({
			data: {
				battleId,
				archiveId: archive.id,
				attackerSide: mine.side,
				attackerWon,
				x: target.x,
				y: target.y,
				attacker: mine.dinoz.name,
				defender: target.dinoz.name,
				fighters: attackers.length + defenders.length,
				losses: losses as unknown as Prisma.InputJsonArray
			}
		});
		await logEvent(tx, battleId, 'fight', {
			fight: record.id,
			archiveId: archive.id,
			unit: mine.id,
			target: target.id,
			attackers: sides.attackers.map(row => row.id),
			defenders: sides.defenders.map(row => row.id),
			fromBehind: move.fromBehind,
			losses: losses as unknown as Prisma.InputJsonArray,
			dead: deadRows.map(row => row.id),
			...(advances ? { x: target.x, y: target.y } : {})
		});
		return { battle: await buildView(tx, battle, userId, now), fightArchiveId: archive.id };
	}, TRANSACTION);
	return reply.send(response);
}

/**
 * A new battle: a fresh board with its obstacles drawn at random, at a random place of the main map.
 * The championship final gets its own darker board.
 */
export function openClanBattle(
	db: Pick<Tx, 'clanBattle'>,
	leftClanId: number,
	rightClanId: number,
	start: Date,
	final = false
) {
	const board = generateClanBattleBoard(Math.random, final);
	return db.clanBattle.create({
		data: {
			leftClanId,
			rightClanId,
			placeId: pickClanBattlePlace(Math.random),
			theme: board.theme,
			obstacles: board.obstacles as unknown as Prisma.InputJsonArray,
			startAt: start,
			endAt: new Date(start.getTime() + CLAN_BATTLE_DURATION_MS),
			lastCountAt: start
		}
	});
}

/** Admin: opens a battle between two clans outside any championship. */
export async function createClanBattle(req: FastifyRequest, reply: FastifyReply) {
	const { leftClanId, rightClanId, startAt } = createClanBattleSchema.parse(req.body);
	if (leftClanId === rightClanId) throw new ExpectedError('clanBattle.sameClan');
	const clans = await prisma.clan.findMany({ where: { id: { in: [leftClanId, rightClanId] } }, select: { id: true } });
	if (clans.length !== 2) throw new ExpectedError('clanNotFound');
	const busy = await prisma.clanBattle.count({
		where: {
			finishedAt: null,
			OR: [leftClanId, rightClanId].flatMap(clanId => [{ leftClanId: clanId }, { rightClanId: clanId }])
		}
	});
	if (busy > 0) throw new ExpectedError('clanBattle.clanBusy');

	const battle = await openClanBattle(prisma, leftClanId, rightClanId, startAt ?? new Date());
	return reply.send({ id: battle.id, placeId: battle.placeId, startAt: battle.startAt, endAt: battle.endAt });
}

/** Scheduled: adds the score counts that fell due and closes the battles whose time is over. */
export async function settleDueClanBattles(): Promise<number> {
	const now = new Date();
	const due = await prisma.clanBattle.findMany({
		where: {
			finishedAt: null,
			startAt: { lte: now },
			OR: [
				{ endAt: { lte: now } },
				{ lastCountAt: { lte: new Date(now.getTime() - CLAN_BATTLE_SCORE_INTERVAL_MS) } }
			]
		},
		select: { id: true }
	});
	for (const { id } of due) {
		await prisma.$transaction(tx => settleClanBattle(tx, id, new Date()), TRANSACTION);
	}
	return due.length;
}
