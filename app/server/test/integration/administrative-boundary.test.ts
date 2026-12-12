import { randomUUID } from 'node:crypto';

import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { DinozState, MoneyType, Role } from '../../../prisma/index.js';
import { updateAdminReportHandler } from '../../src/Admin/Service/adminReportHandler.service.js';
import { ACCESS_TOKEN_COOKIE } from '../../src/config/cookie.js';
import { prisma } from '../../src/prisma.js';
import buildServer from '../../src/server.js';
import { createTestDinoz } from '../helpers/factories/dinoz.factory.js';
import { createTestUser, TEST_USER_PASSWORD } from '../helpers/factories/user.factory.js';

function testUser(role: Role = Role.PLAYER) {
	return createTestUser({ role, name: 'QA' + randomUUID().replaceAll('-', '').slice(0, 12) });
}

async function reportResponse(id: number, role: Role) {
	const request = { params: { id }, body: { status: 'RESOLVED', banDuration: '7d' }, user: { role } };
	const reply = { code: vi.fn().mockReturnThis(), send: vi.fn() };
	await updateAdminReportHandler(request as FastifyRequest, reply as unknown as FastifyReply);
	return reply;
}

describe('administrative boundary on PostgreSQL', () => {
	let ownerId: string;
	beforeAll(async () => {
		ownerId = (await testUser(Role.SUPER_ADMIN)).id;
	});

	it('denies privileged actions to ordinary sessions, even for users with a legacy staff role', async () => {
		const staff = await testUser(Role.ADMIN);
		const target = await testUser();
		const dinoz = await createTestDinoz({ userId: target.id, placeId: PlaceEnum.PLACE_DU_MARCHE });
		const walletKey = { userId_type: { userId: target.id, type: MoneyType.GOLD } };
		const before = await prisma.userWallet.findUniqueOrThrow({ where: walletKey });
		const logCount = await prisma.gameLog.count({ where: { userId: target.id } });
		const app = await buildServer({ startBackgroundJobs: false });
		try {
			await app.ready();
			const login = await app.inject({
				method: 'POST',
				url: '/api/users/login',
				payload: { name: staff.name, password: TEST_USER_PASSWORD }
			});
			expect(login.statusCode).toBe(200);
			const token = login.cookies.find(cookie => cookie.name === ACCESS_TOKEN_COOKIE)?.value;
			expect(Boolean(token)).toBe(true);
			const guest = await app.inject({ url: '/api/admin/reports' });
			expect(guest.statusCode).toBe(401);
			expect(guest.headers['cache-control']).toBe('private, no-store');

			const cookies = { [ACCESS_TOKEN_COOKIE]: token! };
			const reportList = await app.inject({ url: '/api/admin/reports', cookies });
			expect(reportList.statusCode).toBe(403);
			expect(reportList.headers['cache-control']).toBe('private, no-store');
			const reportChange = await app.inject({
				method: 'PATCH',
				url: '/api/admin/reports/1',
				cookies,
				payload: { status: 'RESOLVED' }
			});
			expect(reportChange.statusCode).toBe(403);
			expect(reportChange.headers['cache-control']).toBe('private, no-store');
			const accountPath = `/api/admin/user/${target.id}`;
			const dinozPath = `${accountPath}/dinoz/${dinoz.id}`;
			const deniedAdjust = await app.inject({
				method: 'POST',
				url: `${accountPath}/wallets/update`,
				cookies,
				payload: { type: MoneyType.GOLD, operation: 'add', amount: 100 }
			});
			const deniedMove = await app.inject({
				method: 'PATCH',
				url: `${dinozPath}/place`,
				cookies,
				payload: { placeId: PlaceEnum.FORCEBRUT }
			});
			const deniedState = await app.inject({
				method: 'PATCH',
				url: `${dinozPath}/state`,
				cookies,
				payload: { state: DinozState.frozen, stateTimer: null }
			});
			expect([deniedAdjust.statusCode, deniedMove.statusCode, deniedState.statusCode]).toEqual([403, 403, 403]);
			expect(await prisma.userWallet.findUniqueOrThrow({ where: walletKey })).toEqual(before);
			expect(await prisma.dinoz.findUniqueOrThrow({ where: { id: dinoz.id } })).toEqual(dinoz);
			expect(await prisma.gameLog.count({ where: { userId: target.id } })).toBe(logCount);
			const forum = await app.inject({
				method: 'GET',
				url: '/api/forum/topics/1/moderation-history',
				cookies
			});
			expect(forum.statusCode).toBe(403);
		} finally {
			await app.close();
		}
	});

	it.each(['reportedUserId', 'reportedForumAuthorId'] as const)(
		'protects the owner without updating a report when its target comes from %s',
		async targetField => {
			const reporter = await testUser();
			const report = await prisma.report.create({
				data: { reporterId: reporter.id, [targetField]: ownerId, reason: 'QA synthetic report' }
			});
			const response = await reportResponse(report.id, Role.MODERATOR);
			expect(response.code).toHaveBeenCalledWith(403);
			expect(response.send).toHaveBeenCalledWith(expect.objectContaining({ code: 'admin.superAdminProtected' }));
			const account = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
			expect(account.bannedUntil).toBeNull();
			expect((await prisma.report.findUniqueOrThrow({ where: { id: report.id } })).status).toBe('PENDING');
		}
	);

	it('saves the existing sanction and report resolution together for an ordinary target', async () => {
		const [reporter, target] = await Promise.all([testUser(), testUser()]);
		const report = await prisma.report.create({
			data: { reporterId: reporter.id, reportedUserId: target.id, reason: 'QA synthetic report' }
		});
		const response = await reportResponse(report.id, Role.ADMIN);
		expect(response.code).not.toHaveBeenCalled();
		const account = await prisma.user.findUniqueOrThrow({ where: { id: target.id } });
		expect(account.bannedUntil).toBeInstanceOf(Date);
		expect(account.banReason).toBe(report.reason);
		expect((await prisma.report.findUniqueOrThrow({ where: { id: report.id } })).status).toBe('RESOLVED');
	});
});
