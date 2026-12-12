import type { Prisma } from '../../../../prisma/index.js';
import { patchMonislScenarioStateTx, readMonislScenarioState } from './monislScenarioState.service.js';

export async function recordMonislTrainingMilestoneTx(tx: Prisma.TransactionClient, userId: string, now: Date) {
	const scenario = await readMonislScenarioState(tx, userId);
	if (
		scenario.kind !== 'v2' ||
		scenario.progression < 18 ||
		!scenario.state.milestones.mainStoryCompletedAt ||
		scenario.state.milestones.island100CompletedAt
	)
		return;
	const trained = await tx.dinozMissions.findFirst({
		where: {
			missionKey: 'mcapt5',
			isCompleted: true,
			dinoz: { userId },
			state: { path: ['pepperCompletedBy'], equals: userId }
		},
		select: { id: true }
	});
	if (!trained) return;
	await patchMonislScenarioStateTx(
		tx,
		userId,
		{
			milestones: { island100CompletedAt: now.toISOString() }
		},
		{ preserveUpdatedAt: true }
	);
}
