import { FastifyReply, FastifyRequest } from 'fastify';

import { ACCESS_TOKEN_COOKIE, authCookieBaseOptions } from '../../config/cookie.js';
import { revokeAccountSession } from '../Service/accountSession.service.js';

export async function logoutUser(req: FastifyRequest, reply: FastifyReply) {
	await revokeAccountSession(req.cookies[ACCESS_TOKEN_COOKIE]);
	reply.clearCookie(ACCESS_TOKEN_COOKIE, authCookieBaseOptions);
	return reply.send({ message: 'Logout successful' });
}

export async function logoutAllUser(req: FastifyRequest, reply: FastifyReply) {
	const revoked = await revokeAccountSession(req.cookies[ACCESS_TOKEN_COOKIE], true);
	if (!revoked) return reply.code(401).send({ message: 'Invalid token' });
	reply.clearCookie(ACCESS_TOKEN_COOKIE, authCookieBaseOptions);
	return reply.send({ message: 'Logout successful' });
}
