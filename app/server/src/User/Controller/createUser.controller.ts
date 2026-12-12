import type { FastifyReply, FastifyRequest } from 'fastify';

export const SALT_ROUNDS = 10;

export function getAdmissionStatus(_req: FastifyRequest, reply: FastifyReply) {
	return reply.header('Cache-Control', 'no-store').send({ open: false });
}

export function rejectClosedRegistration(_req: FastifyRequest, reply: FastifyReply) {
	return reply.header('Cache-Control', 'no-store').code(403).send({ code: 'registrationClosed' });
}
