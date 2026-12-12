import type { AdminDinozDetails, AdminDinozMissionEntry } from '@dinorpg/core/models/admin/adminDinoz.js';
import { UpdateAdminDinozMissionPayload } from '@dinorpg/core/models/admin/adminDinozPayloads.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { missionList } from '@dinorpg/core/models/missions/data/index.js';
import { MissionDefinition } from '@dinorpg/core/models/missions/mission.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import { DinozState, OfferStatus, Prisma } from '../../../../prisma/index.js';
import { addStatusToDinoz } from '../../Dinoz/Controller/dinozStatus.controller.js';
import { assertNoDemyomCurseTx } from '../../Dinoz/demyomCurseRestriction.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { addSkillToDinozWithEffects } from '../../Level/Service/learnSkill.service.js';
import { prisma } from '../../prisma.js';
import { withUserGameplayLock, withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';

const missionDefinitionByKey = new Map<string, MissionDefinition>(missionList.map(mission => [mission.key, mission]));

function getMissionDefinitionOrThrow(missionKey: string): MissionDefinition {
	const definition = missionDefinitionByKey.get(missionKey);
	if (!definition) {
		throw new ExpectedError('unknownMission', {
			params: {
				missionKey
			}
		});
	}
	return definition;
}

function toAdminMissionEntry(
	mission: {
		id: number;
		missionKey: string;
		progression: number;
		tracking: number;
		state: unknown;
		isCompleted: boolean;
		startedAt: Date;
		createdAt: Date;
		updatedAt: Date;
	},
	isCurrent: boolean
): AdminDinozMissionEntry {
	const definition = missionDefinitionByKey.get(mission.missionKey);
	const currentGoalIndex =
		definition && !mission.isCompleted && mission.progression >= 0 && mission.progression < definition.goals.length
			? mission.progression
			: null;
	return {
		id: mission.id,
		missionKey: mission.missionKey,
		group: definition?.group ?? null,
		nameKey: definition?.nameKey ?? null,
		beginKey: definition?.beginKey ?? null,
		endKey: definition?.endKey ?? null,
		progression: mission.progression,
		tracking: mission.tracking,
		goalCount: definition?.goals.length ?? null,
		isCompleted: mission.isCompleted,
		isCurrent,
		state: (mission.state ?? null) as AdminDinozMissionEntry['state'],
		currentGoalIndex,
		currentGoal: currentGoalIndex !== null ? (definition?.goals[currentGoalIndex] ?? null) : null,
		startedAt: mission.startedAt.toISOString(),
		createdAt: mission.createdAt.toISOString(),
		updatedAt: mission.updatedAt.toISOString()
	};
}

async function getOwnedDinozOrThrow(userId: string, dinozId: number, db: Pick<typeof prisma, 'dinoz'> = prisma) {
	const dinoz = await db.dinoz.findFirst({
		where: {
			id: dinozId,
			userId
		},
		include: {
			user: {
				select: {
					name: true
				}
			},
			status: {
				select: {
					id: true,
					statusId: true
				}
			},
			skills: {
				select: {
					id: true,
					skillId: true,
					state: true
				}
			},
			unlockableSkills: {
				select: {
					id: true,
					skillId: true
				}
			},
			items: {
				select: {
					id: true,
					itemId: true
				}
			},
			followers: {
				select: {
					id: true,
					name: true,
					level: true
				}
			},
			missions: {
				orderBy: [{ isCompleted: 'asc' }, { updatedAt: 'desc' }]
			}
		}
	});
	if (!dinoz) {
		throw new ExpectedError('dinozNotFound', {
			params: {
				dinozId
			}
		});
	}
	return dinoz;
}

export async function getAdminDinozDetails(userId: string, dinozId: number): Promise<AdminDinozDetails> {
	const dinoz = await getOwnedDinozOrThrow(userId, dinozId);
	const leaderOptions = await prisma.dinoz.findMany({
		where: {
			userId,
			placeId: dinoz.placeId,
			NOT: {
				id: dinozId
			}
		},
		select: {
			id: true,
			name: true,
			level: true
		},
		orderBy: [{ level: 'desc' }, { id: 'asc' }]
	});
	const currentMissionId = dinoz.missions.find(mission => !mission.isCompleted)?.id ?? null;
	const missions = dinoz.missions.map(mission => toAdminMissionEntry(mission, mission.id === currentMissionId));
	const currentMission = missions.find(mission => mission.isCurrent) ?? null;
	return {
		id: dinoz.id,
		userId: dinoz.userId,
		userName: dinoz.user.name,
		name: dinoz.name,
		canRename: dinoz.canRename,
		raceId: dinoz.raceId,
		display: dinoz.display,
		level: dinoz.level,
		life: dinoz.life,
		maxLife: dinoz.maxLife,
		experience: dinoz.experience,
		nbrUpFire: dinoz.nbrUpFire,
		nbrUpWood: dinoz.nbrUpWood,
		nbrUpWater: dinoz.nbrUpWater,
		nbrUpLightning: dinoz.nbrUpLightning,
		nbrUpAir: dinoz.nbrUpAir,
		nextUpElementId: dinoz.nextUpElementId,
		nextUpAltElementId: dinoz.nextUpAltElementId,
		placeId: dinoz.placeId,
		remaining: dinoz.remaining,
		seed: dinoz.seed,
		state: dinoz.state ?? null,
		stateTimer: dinoz.stateTimer?.toISOString() ?? null,
		fight: dinoz.fight,
		gather: dinoz.gather,
		leaderId: dinoz.leaderId,
		createdDate: dinoz.createdDate.toISOString(),
		updatedDate: dinoz.updatedDate.toISOString(),
		status: dinoz.status,
		skills: dinoz.skills,
		unlockableSkills: dinoz.unlockableSkills,
		items: dinoz.items,
		followers: dinoz.followers,
		leaderOptions,
		missions,
		currentMission
	};
}

export async function updateAdminDinozProfile(
	userId: string,
	dinozId: number,
	data: {
		name: string;
		canRename: boolean;
		raceId: number;
		display: string;
	}
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	await prisma.dinoz.update({
		where: { id: dinozId },
		data
	});
}

export async function updateAdminDinozStats(
	userId: string,
	dinozId: number,
	data: {
		level: number;
		life: number;
		maxLife: number;
		experience: number;
		nbrUpFire: number;
		nbrUpWood: number;
		nbrUpWater: number;
		nbrUpLightning: number;
		nbrUpAir: number;
		nextUpElementId: number;
		nextUpAltElementId: number;
		remaining: number;
		order: number | null;
		fight: boolean;
		gather: boolean;
	}
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	if (data.life > data.maxLife) {
		throw new ExpectedError('lifeCannotExceedMaxLife');
	}
	await withUserGameplayTransaction(userId, async tx => {
		await getOwnedDinozStateTx(tx, userId, dinozId);
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		const updated = await tx.dinoz.updateMany({ where: { id: dinozId, userId }, data });
		assertSingleUpdate(updated.count, dinozId);
	});
}

/**
 * Decision 336B: a Dinoz committed to the market stays immobilized, also against administrators.
 * The commitment is the selling state or, for historical inconsistencies, any pending offer of
 * the Dinoz (ONGOING, or ENDED and not yet settled, including offers past their end date still
 * awaiting expiration). A CLAIMED offer is settled and does not count. Only market operations
 * release the commitment. Called inside the owner's gameplay lock (the lock publication,
 * claims and cancellations hold), on data read with the same transaction.
 */
async function assertNoMarketCommitmentTx(tx: Prisma.TransactionClient, dinozId: number, state: DinozState | null) {
	if (state === DinozState.selling) {
		throw new ExpectedError('invalidDinozState');
	}
	const pendingOffer = await tx.offer.findFirst({
		where: { dinozId, status: { in: [OfferStatus.ONGOING, OfferStatus.ENDED] } },
		select: { id: true }
	});
	if (pendingOffer) {
		throw new ExpectedError('invalidDinozState');
	}
}

/** Re-reads the Dinoz inside the transaction; the owner may have changed since the pre-check. */
async function getOwnedDinozStateTx(tx: Prisma.TransactionClient, userId: string, dinozId: number) {
	const dinoz = await tx.dinoz.findFirst({ where: { id: dinozId, userId }, select: { state: true } });
	if (!dinoz) {
		throw new ExpectedError('dinozNotFound', {
			params: {
				dinozId
			}
		});
	}
	return dinoz;
}

/** Rejects writes that raced with another writer after the locked re-read (conditional update). */
function assertSingleUpdate(count: number, dinozId: number) {
	if (count !== 1) {
		throw new ExpectedError('dinozNotFound', {
			params: {
				dinozId
			}
		});
	}
}

export async function updateAdminDinozState(
	userId: string,
	dinozId: number,
	data: {
		state: DinozState | null;
		stateTimer: string | null;
	}
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	// 336B: the selling state can neither be removed, replaced nor created by hand.
	if (data.state === DinozState.selling) {
		throw new ExpectedError('invalidDinozState');
	}
	await withUserGameplayTransaction(userId, async tx => {
		const current = await getOwnedDinozStateTx(tx, userId, dinozId);
		await assertNoMarketCommitmentTx(tx, dinozId, current.state);
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		const updated = await tx.dinoz.updateMany({
			where: { id: dinozId, userId, state: current.state },
			data: {
				state: data.state,
				stateTimer: data.stateTimer ? new Date(data.stateTimer) : null
			}
		});
		assertSingleUpdate(updated.count, dinozId);
	});
}

/**
 * Decision 334B: the teleport runs under the owner's gameplay lock, the lock gold purchases hold
 * while they revalidate shop presence (327B) and market operations hold for that account.
 * Decision 336B: a Dinoz committed to the market cannot be teleported. Ownership, state and
 * pending offers are re-read inside the transaction and the write is conditional, so a rejected
 * request changes nothing. Permissions and accepted places are unchanged.
 */
export async function teleportAdminDinoz(userId: string, dinozId: number, placeId: number) {
	await getOwnedDinozOrThrow(userId, dinozId);
	await withUserGameplayTransaction(userId, async tx => {
		const current = await getOwnedDinozStateTx(tx, userId, dinozId);
		await assertNoMarketCommitmentTx(tx, dinozId, current.state);
		await assertNoActiveMtDungeon(userId, [dinozId], tx);
		const moved = await tx.dinoz.updateMany({
			where: { id: dinozId, userId, state: current.state },
			data: { placeId }
		});
		assertSingleUpdate(moved.count, dinozId);
	});
}

export async function updateAdminDinozLeader(userId: string, dinozId: number, leaderId: number | null) {
	await getOwnedDinozOrThrow(userId, dinozId);
	if (leaderId === dinozId) throw new ExpectedError('cannotFollowSelf');
	await withUserGameplayTransaction(userId, async tx => {
		const dinoz = await tx.dinoz.findFirst({ where: { id: dinozId, userId }, select: { placeId: true } });
		if (!dinoz) throw new ExpectedError('dinozNotFound', { params: { dinozId } });
		if (leaderId !== null) {
			const leader = await tx.dinoz.findFirst({ where: { id: leaderId, userId }, select: { placeId: true } });
			if (!leader) throw new ExpectedError('invalidLeader');
			if (leader.placeId !== dinoz.placeId) {
				throw new ExpectedError('Le leader doit être sur le même lieu que le Dinoz.');
			}
		}
		await assertNoActiveMtDungeon(userId, leaderId === null ? [dinozId] : [dinozId, leaderId], tx);
		const updated = await tx.dinoz.updateMany({ where: { id: dinozId, userId }, data: { leaderId } });
		assertSingleUpdate(updated.count, dinozId);
	});
}

export async function addAdminDinozStatus(userId: string, dinozId: number, statusId: number) {
	await withUserGameplayTransaction(userId, async tx => {
		await getOwnedDinozOrThrow(userId, dinozId, tx);
		if (statusId === DinozStatusId.CUSCOUZ_MALEDICTION)
			throw new ExpectedError('demyomRecoveryRequired', { statusCode: 409 });
		await addStatusToDinoz(dinozId, statusId, tx);
	});
}

export async function removeAdminDinozStatus(userId: string, dinozId: number, statusId: number) {
	await withUserGameplayTransaction(userId, async tx => {
		await getOwnedDinozOrThrow(userId, dinozId, tx);
		if (statusId === DinozStatusId.CUSCOUZ_MALEDICTION) {
			await assertNoDemyomCurseTx(tx, userId, 'removeStatus', dinozId);
		}
		await tx.dinozStatus.deleteMany({ where: { dinozId, statusId } });
	});
}

export async function addAdminDinozSkill(
	userId: string,
	dinozId: number,
	data: {
		skillId: number;
		state?: boolean;
	}
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	await withUserGameplayLock(userId, () =>
		addSkillToDinozWithEffects({
			dinozId,
			userId,
			skillId: data.skillId,
			state: data.state ?? true,
			computeUnlockables: true
		})
	);
}

export async function updateAdminDinozSkillState(
	userId: string,
	dinozId: number,
	data: {
		skillId: number;
		state: boolean;
	}
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	const updated = await prisma.dinozSkills.updateMany({
		where: {
			dinozId,
			skillId: data.skillId
		},
		data: {
			state: data.state
		}
	});
	if (updated.count === 0) {
		throw new ExpectedError('skillNotFound');
	}
}

export async function removeAdminDinozSkill(userId: string, dinozId: number, skillId: number) {
	await getOwnedDinozOrThrow(userId, dinozId);
	await prisma.dinozSkills.deleteMany({
		where: {
			dinozId,
			skillId
		}
	});
}

export async function addAdminDinozUnlockableSkill(userId: string, dinozId: number, skillId: number) {
	await getOwnedDinozOrThrow(userId, dinozId);
	const existing = await prisma.dinozSkillsUnlockable.findFirst({
		where: {
			dinozId,
			skillId
		},
		select: { id: true }
	});

	if (existing) {
		return;
	}
	await prisma.dinozSkillsUnlockable.create({
		data: {
			dinozId,
			skillId
		}
	});
}

export async function removeAdminDinozUnlockableSkill(userId: string, dinozId: number, skillId: number) {
	await getOwnedDinozOrThrow(userId, dinozId);
	await prisma.dinozSkillsUnlockable.deleteMany({
		where: {
			dinozId,
			skillId
		}
	});
}

export async function updateAdminDinozItems(
	userId: string,
	dinozId: number,
	entries: {
		itemId: number;
	}[]
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	await prisma.$transaction(async tx => {
		await tx.dinozItems.deleteMany({
			where: { dinozId }
		});
		const filtered = entries.filter(entry => entry.itemId > 0);
		if (filtered.length === 0) return;
		await tx.dinozItems.createMany({
			data: filtered.map(entry => ({
				dinozId,
				itemId: entry.itemId
			}))
		});
	});
}

export async function updateAdminDinozMission(
	userId: string,
	dinozId: number,
	missionKey: string,
	payload: UpdateAdminDinozMissionPayload
) {
	await getOwnedDinozOrThrow(userId, dinozId);
	const definition = getMissionDefinitionOrThrow(missionKey);
	if (!Number.isInteger(payload.progression) || payload.progression < 0) {
		throw new ExpectedError('missionProgressionMustBePositiveInteger');
	}
	if (!Number.isInteger(payload.tracking) || payload.tracking < 0) {
		throw new ExpectedError('missionTrackingMustBePositiveInteger');
	}
	if (!payload.isCompleted && payload.progression >= definition.goals.length) {
		throw new ExpectedError('missionProgressionOutOfRange');
	}
	const existingMission = await prisma.dinozMissions.findUnique({
		where: {
			missionKey_dinozId: {
				missionKey,
				dinozId
			}
		}
	});
	if (!existingMission) {
		throw new ExpectedError('dinozMissionNotFound', {
			params: {
				missionKey
			}
		});
	}
	const missionState: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput =
		payload.state === null ? Prisma.JsonNull : (payload.state as Prisma.InputJsonValue);
	await prisma.dinozMissions.update({
		where: {
			missionKey_dinozId: {
				missionKey,
				dinozId
			}
		},
		data: {
			progression: payload.isCompleted ? definition.goals.length : payload.progression,
			tracking: payload.tracking,
			state: missionState,
			isCompleted: payload.isCompleted
		}
	});
}

export async function makeAdminDinozMissionReplayable(userId: string, dinozId: number, missionKey: string) {
	await getOwnedDinozOrThrow(userId, dinozId);
	getMissionDefinitionOrThrow(missionKey);
	const existingMission = await prisma.dinozMissions.findUnique({
		where: {
			missionKey_dinozId: {
				missionKey,
				dinozId
			}
		}
	});
	if (!existingMission) {
		throw new ExpectedError('dinozMissionNotFound', {
			params: {
				missionKey
			}
		});
	}
	if (!existingMission.isCompleted) {
		throw new ExpectedError('onlyCompletedMissionsCanBeReplayable');
	}
	await prisma.dinozMissions.delete({
		where: {
			missionKey_dinozId: {
				missionKey,
				dinozId
			}
		}
	});
}
