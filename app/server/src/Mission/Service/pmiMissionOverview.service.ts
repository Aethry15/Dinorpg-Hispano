import { dialogDefinitions } from '@dinorpg/core/models/dialogs/data/index.js';
import type { DialogDefinition } from '@dinorpg/core/models/dialogs/dialog.js';
import { DINOZ_STATE } from '@dinorpg/core/models/dinoz/dinozState.js';
import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { isPepperMission } from '@dinorpg/core/models/missions/data/pepper.missions.js';
import type { MissionDefinition } from '@dinorpg/core/models/missions/mission.js';
import type {
	PmiMissionAccountOverview,
	PmiMissionCounts,
	PmiMissionGroup
} from '@dinorpg/core/models/missions/missionResponse.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import type { FastifyRequest } from 'fastify';

import type { Prisma } from '../../../../prisma/index.js';
import {
	buildDialogAccountContext,
	buildDialogDinozContext,
	type DialogContext,
	dialogContextDinozSelect
} from '../../Dialog/Controller/dialog.context.js';
import { prisma } from '../../prisma.js';
import { readMonislScenarioState } from '../../Scenario/Service/monislScenarioState.service.js';
import { checkDialogCondition } from '../../utils/conditions/checkDialogCondition.js';
import { canReadClinicMissions } from '../Controller/clinicMission.access.js';
import { getMissionDefinitions } from '../Controller/mission.registry.js';
import { checkMissionStartCondition } from '../Controller/mission.startConditions.js';
import { getPmiMissionRewards, listPmiMissionRewardLogs } from './pmiMissionRewards.service.js';

const missionDialogs = new Map<string, Set<DialogDefinition>>();
for (const dialog of dialogDefinitions as readonly DialogDefinition[]) {
	for (const phase of Object.values(dialog.phases)) {
		for (const action of phase.special ?? []) {
			if (action.type !== 'missions') continue;
			const group = missionDialogs.get(action.group) ?? new Set<DialogDefinition>();
			group.add(dialog);
			missionDialogs.set(action.group, group);
		}
	}
}

const baseDialog = missionDialogs.values().next().value?.values().next().value;
const pmiDinozSelect = {
	...dialogContextDinozSelect,
	name: true,
	display: true,
	state: true,
	missions: {
		select: { missionKey: true, progression: true, isCompleted: true, startedAt: true, updatedAt: true }
	}
} satisfies Prisma.DinozSelect;

type PmiDinoz = Prisma.DinozGetPayload<{ select: typeof pmiDinozSelect }>;
type PmiVisibility = {
	account: Omit<DialogContext, 'dinoz'>;
	clinic: boolean;
	pepperStage?: number;
};

type VisibleMission = {
	definition: MissionDefinition;
	npc: DialogDefinition;
	previous: PmiDinoz['missions'][number] | undefined;
};

function showsGroup(dialog: DialogDefinition, group: string, context: DialogContext): boolean {
	const atNpc = { ...context, dialog, dinoz: { ...context.dinoz, placeId: dialog.place } };
	if (dialog.cond && !checkDialogCondition(dialog.cond, atNpc)) return false;
	const phases = [dialog.first ?? 'begin'];
	const seen = new Set<string>();
	while (phases.length) {
		const id = phases.pop()!;
		if (seen.has(id)) continue;
		seen.add(id);
		const phase = dialog.phases[id];
		if (!phase) continue;
		if (phase.special?.some(action => action.type === 'missions' && action.group === group)) return true;
		for (const id of phase.next ?? []) {
			const link = dialog.links[id];
			if (link && (!link.cond || checkDialogCondition(link.cond, atNpc))) phases.push(link.target ?? id);
		}
	}
	return false;
}

function pmiForbidden() {
	return new ExpectedError('dialogNotAvailable', { statusCode: 403 });
}

async function assertPmi(tx: Prisma.TransactionClient, userId: string): Promise<void> {
	const pmi = await tx.userRewards.findUnique({
		where: { rewardId_userId: { rewardId: Reward.PMI, userId } },
		select: { id: true }
	});
	if (!pmi) throw pmiForbidden();
}

async function readVisibility(
	tx: Prisma.TransactionClient,
	userId: string,
	dinoz: PmiDinoz[]
): Promise<PmiVisibility | null> {
	if (!baseDialog || dinoz.length === 0) return null;
	const account = await buildDialogAccountContext(tx, { userId, dialog: baseDialog });
	const clinic = await canReadClinicMissions(tx, userId);
	const hasPepperCandidate = dinoz.some(entry => entry.status.some(status => status.statusId === DinozStatusId.MONISL));
	const monisl = account.world.activeFeatures.has('monisl');
	if (!monisl || !hasPepperCandidate) return { account, clinic };
	const scenario = await readMonislScenarioState(tx, userId);
	return { account, clinic, pepperStage: scenario.kind === 'v2' ? scenario.progression : undefined };
}

function isPepperVisible(
	context: DialogContext,
	stage: number | undefined,
	missionKey: string,
	previous: VisibleMission['previous']
): boolean {
	if (!context.world.activeFeatures.has('monisl')) return previous?.isCompleted === true;
	const { statusIds, completedMissionKeys } = context.dinoz;
	const presented = statusIds.has(DinozStatusId.PEPPER_INTRODUCED) || completedMissionKeys.has('mcapt1');
	if (stage === undefined || !statusIds.has(DinozStatusId.MONISL) || !presented) return false;
	return previous !== undefined || missionKey !== 'mcapt5' || (stage === 18 && completedMissionKeys.has('mcapt4'));
}

async function getVisibleMissions(
	tx: Prisma.TransactionClient,
	dinoz: PmiDinoz,
	visibility: PmiVisibility | null
): Promise<VisibleMission[]> {
	if (!visibility) return [];
	const context = { ...visibility.account, dinoz: buildDialogDinozContext(dinoz, dinoz.missions) };
	const saved = new Map(dinoz.missions.map(mission => [mission.missionKey, mission]));
	const eligibleNPCs = new Map<string, DialogDefinition>();
	for (const [group, dialogs] of missionDialogs) {
		if (group === 'infirmiere' && !visibility.clinic) continue;
		for (const dialog of dialogs) {
			if (showsGroup(dialog, group, context)) {
				eligibleNPCs.set(group, dialog);
				break;
			}
		}
	}

	const visible: VisibleMission[] = [];
	for (const definition of getMissionDefinitions()) {
		if (definition.group === 'infirmiere' && !visibility.clinic) continue;
		const previous = saved.get(definition.key);
		if (isPepperMission(definition.key) && !isPepperVisible(context, visibility.pepperStage, definition.key, previous))
			continue;
		const npc =
			eligibleNPCs.get(definition.group) ??
			(previous ? missionDialogs.get(definition.group)?.values().next().value : undefined);
		if (!npc) continue;
		if (
			!previous &&
			!(await checkMissionStartCondition(tx, {
				dinoz,
				condition: definition.condition,
				completedMissionKeys: context.dinoz.completedMissionKeys
			}))
		)
			continue;
		visible.push({ definition, npc, previous });
	}
	return visible;
}

function countVisibleMissions(missions: VisibleMission[]): PmiMissionCounts {
	const counts = { completed: 0, inProgress: 0, available: 0, total: missions.length };
	for (const { previous } of missions) {
		if (previous?.isCompleted) counts.completed++;
		else if (previous) counts.inProgress++;
		else counts.available++;
	}
	return counts;
}

export async function getPmiMissionAccountOverview(
	tx: Prisma.TransactionClient,
	userId: string
): Promise<PmiMissionAccountOverview> {
	await assertPmi(tx, userId);
	const dinoz = await tx.dinoz.findMany({ where: { userId }, select: pmiDinozSelect, orderBy: { id: 'asc' } });
	const visibility = await readVisibility(tx, userId, dinoz);
	const counts = countVisibleMissions([]);
	const summaries: PmiMissionAccountOverview['dinoz'] = [];
	for (const entry of dinoz) {
		const individual = countVisibleMissions(await getVisibleMissions(tx, entry, visibility));
		counts.completed += individual.completed;
		counts.inProgress += individual.inProgress;
		counts.available += individual.available;
		counts.total += individual.total;
		summaries.push({
			id: entry.id,
			name: entry.name,
			display: entry.display,
			frozen: entry.state === DINOZ_STATE.frozen,
			counts: individual
		});
	}
	return { counts, dinoz: summaries };
}

export async function getPmiMissionOverview(
	tx: Prisma.TransactionClient,
	params: { userId: string; dinozId: number }
): Promise<PmiMissionGroup[]> {
	const { userId, dinozId } = params;
	await assertPmi(tx, userId);
	const dinoz = await tx.dinoz.findFirst({ where: { id: dinozId, userId }, select: pmiDinozSelect });
	if (!dinoz) throw pmiForbidden();

	const visibility = await readVisibility(tx, userId, [dinoz]);
	const visible = await getVisibleMissions(tx, dinoz, visibility);
	const logs = visible.some(mission => mission.previous?.isCompleted)
		? await listPmiMissionRewardLogs(tx, userId, dinozId)
		: [];
	const groups = new Map<string, PmiMissionGroup>();
	for (const { definition, npc, previous } of visible) {
		const group: PmiMissionGroup = groups.get(definition.group) ?? {
			group: definition.group,
			npcNameKey: npc.name,
			placeId: npc.place,
			missions: []
		};
		const descriptor = { key: definition.key, nameKey: definition.nameKey };
		if (previous?.isCompleted) {
			group.missions.push({
				...descriptor,
				status: 'COMPLETED',
				currentStep: null,
				rewards: getPmiMissionRewards(definition, logs, previous, userId)
			});
		} else if (previous) {
			group.missions.push({ ...descriptor, status: 'IN_PROGRESS', currentStep: previous.progression + 1 });
		} else {
			group.missions.push({ ...descriptor, status: 'AVAILABLE', currentStep: null });
		}
		groups.set(definition.group, group);
	}
	return [...groups.values()];
}

export function getPmiMissionAccountOverviewHandler(req: FastifyRequest): Promise<PmiMissionAccountOverview> {
	return prisma.$transaction(tx => getPmiMissionAccountOverview(tx, req.user.id), { isolationLevel: 'RepeatableRead' });
}

export async function getPmiMissionOverviewHandler(req: FastifyRequest<{ Params: { id: string } }>) {
	const dinozId = Number(req.params.id);
	if (!/^[1-9]\d*$/.test(req.params.id) || dinozId > 2_147_483_647)
		throw new ExpectedError('dialogNotAvailable', { statusCode: 400 });
	return prisma.$transaction(tx => getPmiMissionOverview(tx, { userId: req.user.id, dinozId }), {
		isolationLevel: 'RepeatableRead'
	});
}
