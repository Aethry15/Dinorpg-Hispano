import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { StaffAccess } from '../Staff/access.js';
import { admissionChange, admissionPhase, createAdmissionOperations } from './operations.js';

const id = z.object({ operationId: z.uuid() });
const key = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const target = z.object({ phase: admissionPhase, change: admissionChange });
const verify = target.extend({ handle: key, code: z.string().regex(/^[0-9]{6}$/) }).strict();
const apply = target.extend({ handle: key }).strict();
const proposal = z
	.object({
		caseId: z.uuid(),
		idempotencyKey: z.uuid(),
		reason: z.string().trim().min(1).max(500),
		change: admissionChange
	})
	.strict();

export function registerStaffAdmissionRoutes(
	app: FastifyInstance,
	access: StaffAccess,
	token: (req: FastifyRequest) => string | undefined
) {
	const operations = createAdmissionOperations(access);
	const denied = (reply: FastifyReply) => reply.code(403).send({ code: 'staffDenied' });
	async function respond(reply: FastifyReply, task: Promise<unknown>) {
		const result = await task;
		return result === null ? denied(reply) : reply.send(result);
	}

	app.get('/admission', async (req, reply) => respond(reply, operations.read(token(req))));
	app.post('/admission/propose', async (req, reply) => {
		const body = proposal.safeParse(req.body);
		if (!body.success) return denied(reply);
		const { caseId, idempotencyKey, reason, change } = body.data;
		return respond(reply, operations.propose(token(req), caseId, idempotencyKey, reason, change));
	});
	app.post('/admission/:operationId/challenge', async (req, reply) => {
		const params = id.safeParse(req.params);
		const body = target.strict().safeParse(req.body);
		if (!params.success || !body.success) return denied(reply);
		return respond(reply, operations.challenge(token(req), params.data.operationId, body.data.phase, body.data.change));
	});
	app.post('/admission/:operationId/verify', async (req, reply) => {
		const params = id.safeParse(req.params);
		const body = verify.safeParse(req.body);
		if (!params.success || !body.success) return denied(reply);
		const { phase, change, handle, code } = body.data;
		return respond(
			reply,
			operations.verify(token(req), params.data.operationId, phase, change, handle, code, req.raw.socket.remoteAddress!)
		);
	});
	app.post('/admission/:operationId/apply', async (req, reply) => {
		const params = id.safeParse(req.params);
		const body = apply.safeParse(req.body);
		if (!params.success || !body.success) return denied(reply);
		const { phase, change, handle } = body.data;
		return respond(reply, operations.apply(token(req), params.data.operationId, phase, change, handle));
	});
}
