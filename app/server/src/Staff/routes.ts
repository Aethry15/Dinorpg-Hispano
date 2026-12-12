import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { registerStaffAdmissionRoutes } from '../Admission/staffRoutes.js';
import { prisma } from '../prisma.js';
import { createStaffAccess, type StaffQaPolicy } from './access.js';
import { createStaffCases } from './cases.js';

const sessionCookie = 'staff_qa_session';
const flowCookie = 'staff_qa_flow';
const cookieSettings = { path: '/api/staff', httpOnly: true, secure: true, sameSite: 'strict' as const };
const credentials = z.object({ login: z.string().min(1).max(128), password: z.string().min(1).max(72) });
const handle = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const code = z.string().max(22);
const otp = code;
const caseParams = z.object({ caseId: z.uuid() });
const operationParams = z.object({ operationId: z.uuid() });
const phase = z.enum(['APPROVE', 'EXECUTE']);

export async function verifyStaffQaDestination(policy: Pick<StaffQaPolicy, 'origin'>) {
	const destination = new URL(process.env.DATABASE_URL ?? '');
	const origin = new URL(policy.origin);
	const label = process.env.M1C_EXPECTED_CLUSTER;
	if (
		process.env.NODE_ENV !== 'test' ||
		!label ||
		destination.hostname !== '127.0.0.1' ||
		destination.port !== '55432' ||
		destination.pathname !== '/dinorpg_test' ||
		destination.username !== 'm1c_test' ||
		origin.hostname !== '127.0.0.1' ||
		origin.origin !== policy.origin
	) {
		throw new Error('Staff QA requires the isolated verified destination');
	}
	const [identity] = await prisma.$queryRaw<{ valid: boolean }[]>`
		SELECT current_database() = 'dinorpg_test' AND host(inet_server_addr()) = '127.0.0.1'
			AND inet_server_port() = 55432 AND current_setting('cluster_name') = ${label}
			AND current_user = 'm1c_test' AND session_user = current_user
			AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND NOT rolsuper
				AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) AS valid`;
	if (!identity?.valid) throw new Error('Staff QA database identity does not match');
}

function denied(reply: FastifyReply, status = 403) {
	return reply.code(status).send({ code: 'staffDenied' });
}

export async function staffQaRoutes(
	app: FastifyInstance,
	{ policy, admission }: { policy: StaffQaPolicy; admission?: boolean }
) {
	await verifyStaffQaDestination(policy);
	const access = await createStaffAccess(policy);
	const cases = createStaffCases(access);
	app.addHook('onRequest', async (request, reply) => {
		reply.header('Cache-Control', 'private, no-store');
		reply.header('Referrer-Policy', 'no-referrer');
		if (
			request.raw.socket.remoteAddress !== '127.0.0.1' ||
			(request.method !== 'GET'
				? request.headers.origin !== policy.origin
				: request.headers.origin && request.headers.origin !== policy.origin)
		) {
			return denied(reply);
		}
	});
	app.setErrorHandler((_error, _request, reply) => {
		return reply.code(503).send({ code: 'staffUnavailable' });
	});
	const staffToken = (req: FastifyRequest) => req.cookies[sessionCookie];
	if (admission) registerStaffAdmissionRoutes(app, access, staffToken);
	const flowToken = (req: FastifyRequest) => req.cookies[flowCookie];
	const client = (req: FastifyRequest) => req.raw.socket.remoteAddress!;
	async function result<T>(reply: FastifyReply, value: Promise<T | null>) {
		const response = await value;
		return response === null ? denied(reply) : reply.send(response);
	}

	app.get('/availability', async () => ({ available: true }));
	app.get('/me', async (req, reply) =>
		result(
			reply,
			access.withSession(staffToken(req), async (_tx, staff) => ({ role: staff.role }))
		)
	);

	app.post('/login', async (req, reply) => {
		const body = credentials.extend({ code: otp }).strict().safeParse(req.body);
		const loggedIn = body.success ? await access.login(body.data, client(req)) : null;
		if (!loggedIn) return denied(reply, 401);
		return reply.setCookie(sessionCookie, loggedIn.token, cookieSettings).send({ authenticated: true });
	});
	app.post('/logout', async (req, reply) => {
		await access.logout(staffToken(req), false);
		return reply.clearCookie(sessionCookie, cookieSettings).code(204).send();
	});
	app.post('/logout-all', async (req, reply) => {
		if (!(await access.logout(staffToken(req), true))) return denied(reply);
		return reply.clearCookie(sessionCookie, cookieSettings).code(204).send();
	});
	app.post('/enrollment/start', async (req, reply) => {
		const body = credentials.extend({ authority: handle }).strict().safeParse(req.body);
		const started = body.success ? await access.claimEnrollment(body.data, client(req)) : null;
		if (!started) return denied(reply);
		return reply.setCookie(flowCookie, started.token, cookieSettings).send({ ready: true });
	});
	app.post('/enrollment/factor', async (req, reply) => result(reply, access.enrollment(flowToken(req), client(req))));
	app.post('/enrollment/confirm', async (req, reply) => {
		const body = z.object({ code: otp }).strict().safeParse(req.body);
		const confirmed = body.success ? await access.confirmEnrollment(flowToken(req), body.data.code, client(req)) : null;
		if (!confirmed) return denied(reply);
		return reply.clearCookie(flowCookie, cookieSettings).send(confirmed);
	});
	app.post('/recovery/start', async (req, reply) => {
		const body = credentials.strict().safeParse(req.body);
		const started = body.success ? await access.beginRecovery(body.data, client(req)) : null;
		if (!started) return denied(reply);
		return reply.setCookie(flowCookie, started.token, cookieSettings).send({ ready: true });
	});
	app.post('/recovery/confirm', async (req, reply) => {
		const body = z.object({ code }).strict().safeParse(req.body);
		if (!body.success || !(await access.recover(flowToken(req), body.data.code, client(req)))) return denied(reply);
		return reply.clearCookie(sessionCookie, cookieSettings).send({ reenrollment: true });
	});

	app.get('/cases/:caseId', async (req, reply) => {
		const params = caseParams.safeParse(req.params);
		return params.success ? result(reply, cases.readCase(staffToken(req), params.data.caseId)) : denied(reply);
	});
	app.get('/cases/:caseId/audit', async (req, reply) => {
		const params = caseParams.safeParse(req.params);
		return params.success ? result(reply, cases.readAudit(staffToken(req), params.data.caseId)) : denied(reply);
	});
	app.post('/cases/:caseId/review', async (req, reply) => {
		const params = caseParams.safeParse(req.params);
		const body = z.object({ idempotencyKey: z.uuid() }).strict().safeParse(req.body);
		return params.success && body.success
			? result(reply, cases.propose(staffToken(req), params.data.caseId, body.data.idempotencyKey))
			: denied(reply);
	});
	app.post('/operations/:operationId/challenge', async (req, reply) => {
		const params = operationParams.safeParse(req.params);
		const body = z.object({ phase }).strict().safeParse(req.body);
		return params.success && body.success
			? result(reply, cases.challenge(staffToken(req), params.data.operationId, body.data.phase))
			: denied(reply);
	});
	app.post('/operations/:operationId/verify', async (req, reply) => {
		const params = operationParams.safeParse(req.params);
		const body = z.object({ phase, handle, code: otp }).strict().safeParse(req.body);
		if (
			!params.success ||
			!body.success ||
			!(await cases.verify(
				staffToken(req),
				params.data.operationId,
				body.data.phase,
				body.data.handle,
				body.data.code,
				client(req)
			))
		) {
			return denied(reply);
		}
		return reply.send({ verified: true });
	});
	app.post('/operations/:operationId/apply', async (req, reply) => {
		const params = operationParams.safeParse(req.params);
		const body = z.object({ phase, handle }).strict().safeParse(req.body);
		return params.success && body.success
			? result(reply, cases.apply(staffToken(req), params.data.operationId, body.data.phase, body.data.handle))
			: denied(reply);
	});
}
