import { getClanActionDefinition } from '@dinorpg/core/models/clan/clanActions.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { CLINIC_SCENARIO_KEY, CLINIC_SCENARIO_STEPS } from '@dinorpg/core/models/scenarios/data/clinicScenario.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';

const hopita = getClanActionDefinition('hopita');
if (!hopita) throw new Error('Missing clan construction action hopita');
const requiredActions = hopita.requiredActions;

export async function canReadClinicMissions(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
	if (!gameConfig.world.activeFeatures.includes('clinik')) return false;
	const scenario = await tx.userScenario.findUnique({
		where: { scenarioKey_userId: { userId, scenarioKey: CLINIC_SCENARIO_KEY } },
		select: { progression: true }
	});
	if (!scenario || scenario.progression < CLINIC_SCENARIO_STEPS.CLINIC_OPEN) return false;
	const member = await tx.clanMember.findUnique({
		where: { userId },
		select: { clanId: true }
	});
	if (!member) return false;
	const progress = await tx.clanActionProgress.findUnique({
		where: { clanId_actionKey: { clanId: member.clanId, actionKey: 'hopita' } },
		select: { progress: true, completedAt: true }
	});
	return !!progress?.completedAt && progress.progress >= requiredActions;
}

/** Protéger les URL de groupe/start contre une utilisation sans clinique construite. */
export async function assertClinicMissionAccess(
	tx: Prisma.TransactionClient,
	params: { userId: string; dinozId: number },
	mode: 'interaction' | 'pmi' = 'interaction'
): Promise<void> {
	if (!gameConfig.world.activeFeatures.includes('clinik')) {
		throw new ExpectedError('clinic.missionsUnavailable', { statusCode: 403 });
	}
	// Requêtes séquentielles sur le même client de transaction Prisma.
	const dinoz = await tx.dinoz.findUnique({
		where: { id: params.dinozId },
		select: { userId: true, placeId: true, state: true, life: true }
	});
	if (
		!dinoz ||
		dinoz.userId !== params.userId ||
		(mode === 'interaction' && (dinoz.placeId !== PlaceEnum.CLINIQUE || dinoz.state !== null || dinoz.life <= 0)) ||
		!(await canReadClinicMissions(tx, params.userId))
	) {
		throw new ExpectedError('clinic.missionsUnavailable', { statusCode: 403 });
	}
}
