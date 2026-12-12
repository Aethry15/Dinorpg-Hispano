import type { MtDungeonPublicSession } from '../../services/mtDungeon.service.js';

export function mtDungeonBoundaryAction(run: Pick<MtDungeonPublicSession, 'suspended' | 'boundaryAction'>) {
	return run.suspended ? null : run.boundaryAction;
}
