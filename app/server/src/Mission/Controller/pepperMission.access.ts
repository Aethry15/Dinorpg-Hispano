import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

import type { Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { readMonislScenarioState } from '../../Scenario/Service/monislScenarioState.service.js';

export async function readPepperAccess(tx: Prisma.TransactionClient, userId: string, dinozId: number) {
	if (!gameConfig.world.activeFeatures.includes('monisl')) return null;
	const dinoz = await tx.dinoz.findFirst({
		where: { userId, id: dinozId, status: { some: { statusId: DinozStatusId.MONISL } } },
		select: {
			id: true,
			placeId: true,
			life: true,
			state: true,
			canRename: true,
			concentration: { select: { dinozId: true } },
			status: { where: { statusId: DinozStatusId.PEPPER_INTRODUCED }, select: { id: true } },
			missions: {
				where: { isCompleted: true, missionKey: { in: ['mcapt1', 'mcapt4', 'mcapt5'] } },
				select: { missionKey: true }
			}
		}
	});
	if (!dinoz) return null;
	const scene = await readMonislScenarioState(tx, userId);
	if (scene.kind !== 'v2') return null;
	const completed = new Set(dinoz.missions.map(mission => mission.missionKey));
	return {
		placeId: dinoz.placeId,
		stage: scene.progression,
		presented: dinoz.status.length > 0 || completed.has('mcapt1'),
		available: dinoz.life > 0 && !dinoz.state && !dinoz.canRename && !dinoz.concentration,
		completed
	};
}

export async function assertPepperAccess(
	tx: Prisma.TransactionClient,
	userId: string,
	dinozId: number,
	options: { atNpc?: boolean; mission?: string } = {}
) {
	const access = await readPepperAccess(tx, userId, dinozId);
	if (
		!access?.presented ||
		!access.available ||
		(options.atNpc && access.placeId !== PlaceEnum.AVANT_POSTE_VEGETOX) ||
		(options.mission === 'mcapt5' && (access.stage !== 18 || !access.completed.has('mcapt4')))
	) {
		throw new ExpectedError('dialogNotAvailable', { statusCode: 409 });
	}
	return access;
}
