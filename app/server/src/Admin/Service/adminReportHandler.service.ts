import type { FastifyReply, FastifyRequest } from 'fastify';

import { type Prisma, Role } from '../../../../prisma/index.js';
import { prisma } from '../../prisma.js';
import {
	adminReportParamsSchema,
	adminReportQuerySchema,
	updateAdminReportSchema
} from '../Schema/adminReport.schema.js';

export async function getAdminReportsHandler(request: FastifyRequest, reply: FastifyReply) {
	const query = adminReportQuerySchema.safeParse(request.query);
	const page = query.success ? query.data.page : 1;
	const pageSize = 10;

	const [reports, total] = await prisma.$transaction([
		prisma.report.findMany({
			orderBy: { createdAt: 'desc' },
			skip: (page - 1) * pageSize,
			take: pageSize,
			include: {
				reporter: { select: { id: true, name: true } },
				reportedUser: { select: { id: true, name: true } },
				reportedDinoz: { select: { id: true, name: true, userId: true } },
				reportedClan: { select: { id: true, name: true } }
			}
		}),
		prisma.report.count()
	]);

	return reply.send({ reports, total });
}

export async function updateAdminReportHandler(request: FastifyRequest, reply: FastifyReply) {
	const params = adminReportParamsSchema.safeParse(request.params);
	const body = updateAdminReportSchema.safeParse(request.body);
	if (!params.success || !body.success) {
		return reply.status(400).send({ message: 'Invalid payload' });
	}

	const { id } = params.data;
	const { status, comment, banDuration, muteDuration } = body.data;
	const actorCanModifyOwner = request.user.role === Role.SUPER_ADMIN;

	const result = await prisma.$transaction(async tx => {
		const report = await tx.report.findUnique({
			where: { id },
			select: { reason: true, reportedUserId: true, reportedForumAuthorId: true }
		});
		if (!report) return { outcome: 'report-not-found' } as const;

		const targetUserId = report.reportedUserId ?? report.reportedForumAuthorId;
		const sanction: Prisma.UserUpdateManyMutationInput = {};
		const now = Date.now();
		if (banDuration !== undefined) {
			const bannedUntil = sanctionEnd(banDuration, now);
			if (bannedUntil !== undefined) {
				sanction.bannedUntil = bannedUntil;
				sanction.banReason = bannedUntil ? report.reason : null;
			}
		}
		if (muteDuration !== undefined) {
			const mutedUntil = sanctionEnd(muteDuration, now);
			if (mutedUntil !== undefined) {
				sanction.mutedUntil = mutedUntil;
				sanction.muteReason = mutedUntil ? report.reason : null;
			}
		}
		if (targetUserId && Object.keys(sanction).length > 0) {
			// Check the protected role in the write, so a concurrent role change cannot bypass it.
			const updated = await tx.user.updateMany({
				where: { id: targetUserId, ...(actorCanModifyOwner ? {} : { role: { not: Role.SUPER_ADMIN } }) },
				data: sanction
			});
			if (updated.count === 0) {
				const target = await tx.user.findUnique({ where: { id: targetUserId }, select: { id: true } });
				return { outcome: target ? 'owner-protected' : 'target-not-found' } as const;
			}
		}

		const updated = await tx.report.update({
			where: { id },
			data: { status, comment },
			include: {
				reporter: { select: { id: true, name: true } },
				reportedUser: { select: { id: true, name: true } },
				reportedDinoz: { select: { id: true, name: true } },
				reportedClan: { select: { id: true, name: true } }
			}
		});
		return { outcome: 'updated', report: updated } as const;
	});

	if (result.outcome === 'owner-protected') {
		return reply.code(403).send({
			code: 'admin.superAdminProtected',
			message: 'Only SUPER_ADMIN may modify the SUPER_ADMIN account.'
		});
	}
	if (result.outcome === 'report-not-found') return reply.code(404).send({ message: 'Report not found' });
	if (result.outcome === 'target-not-found') return reply.code(404).send({ message: 'Reported user not found' });
	return reply.send(result.report);
}

function sanctionEnd(duration: string | null, now: number): Date | null | undefined {
	if (duration === 'none' || duration === null) return null;
	const day = 24 * 60 * 60 * 1000;
	if (duration === '7d') return new Date(now + 7 * day);
	if (duration === '1m') return new Date(now + 30 * day);
	if (duration === '6m') return new Date(now + 180 * day);
	if (duration === 'def') return new Date(now + 100 * 365 * day);
}
