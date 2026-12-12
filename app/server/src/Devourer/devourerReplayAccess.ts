import type { FastifyJWT } from '@fastify/jwt';

import type { Prisma } from '../../../prisma/index.js';

const participantFields = ['userId', 'leftUserId', 'rightUserId'] as const;
type ReplayAccounts = Record<(typeof participantFields)[number], string | null>;

const isAdministrator = (viewer: FastifyJWT['user']) => viewer.role === 'ADMIN' || viewer.role === 'SUPER_ADMIN';

export function canReadDevourerReplay(viewer: FastifyJWT['user'], accounts: ReplayAccounts): boolean {
	return isAdministrator(viewer) || participantFields.some(field => accounts[field] === viewer.id);
}

export function archivedFightVisibility(viewer: FastifyJWT['user']): Prisma.FightArchiveWhereInput {
	return isAdministrator(viewer)
		? {}
		: { OR: [{ devourerPlaceId: null }, ...participantFields.map(field => ({ [field]: viewer.id }))] };
}
