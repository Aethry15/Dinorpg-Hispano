import { NotificationType } from '@dinorpg/core/models/notif/notifType.js';

import type { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

export async function newNotif(
	userId: string,
	type: NotificationType,
	content?: any,
	db: Pick<Prisma.TransactionClient, 'notification'> = prisma
) {
	return db.notification.create({
		data: {
			userId,
			type,
			content: content || {}
		}
	});
}
