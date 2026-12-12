import { Prisma } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';

export async function setUser(userId: string, user: Prisma.UserUpdateInput, db: Pick<typeof prisma, 'user'> = prisma) {
	const userData = await db.user.update({
		where: {
			id: userId
		},
		data: user
	});

	return userData;
}
