import { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { ACCESS_TOKEN_COOKIE } from '../../config/cookie.js';
import { prisma } from '../../prisma.js';
import {
	type AccountMail,
	mailLanguages,
	recoverAccountPassword,
	requestEmailVerification,
	requestPasswordRecovery,
	verifyAccountEmail
} from '../Service/accountRecovery.service.js';

const language = z.enum(mailLanguages).optional();
const verifyRequest = z.object({ email: z.email(), password: z.string().min(6), language });
const verifyInput = z.object({ token: z.string() });
const recoveryRequest = z.object({ name: z.string(), language });
const recoveryInput = z.object({ token: z.string(), password: z.string().min(6) });

export function accountRecoveryRoutes(app: FastifyInstance, mail?: AccountMail) {
	const context = { tags: ['Users'] };
	app.get('/me/email', { preHandler: [app.authenticate], schema: context }, async (req, reply) => {
		const identity = await prisma.accountIdentity.findUnique({
			where: { userId: req.user.id },
			select: { verifiedAt: true }
		});
		return reply.send({ verified: Boolean(identity?.verifiedAt), available: Boolean(mail) });
	});
	app.post<{ Body: z.infer<typeof verifyRequest> }>(
		'/me/email/request',
		{ preHandler: [app.authenticate], schema: { ...context, body: verifyRequest } },
		async (req, reply) => {
			if (!mail) return reply.code(503).send({ code: 'identityUnavailable' });
			const message = await requestEmailVerification(
				req.cookies[ACCESS_TOKEN_COOKIE],
				req.body.email,
				req.body.password
			);
			if (!message) return reply.code(403).send({ code: 'identityVerificationRejected' });
			await mail({ ...message, language: req.body.language }).catch(() =>
				req.log.warn('Account verification delivery failed')
			);
			return reply.code(202).send({ accepted: true });
		}
	);
	app.post<{ Body: z.infer<typeof verifyInput> }>(
		'/me/email/confirm',
		{ preHandler: [app.authenticate], schema: { ...context, body: verifyInput } },
		async (req, reply) => {
			const verified = await verifyAccountEmail(req.cookies[ACCESS_TOKEN_COOKIE], req.body.token);
			if (!verified) return reply.code(400).send({ code: 'identityCredentialRejected' });
			return reply.send({ verified: true });
		}
	);
	app.post<{ Body: z.infer<typeof recoveryRequest> }>(
		'/access-recovery/request',
		{ schema: { ...context, body: recoveryRequest } },
		(req, reply) => {
			reply.code(202).send({ accepted: true });
			// Account-dependent work runs after the same response for every name.
			if (mail) {
				void requestPasswordRecovery(req.body.name)
					.then(message => (message ? mail({ ...message, language: req.body.language }) : undefined))
					.catch(() => req.log.warn('Account recovery delivery failed'));
			}
			return reply;
		}
	);
	app.post<{ Body: z.infer<typeof recoveryInput> }>(
		'/access-recovery/confirm',
		{ schema: { ...context, body: recoveryInput } },
		async (req, reply) => {
			const recovered = await recoverAccountPassword(req.body.token, req.body.password);
			if (!recovered) return reply.code(400).send({ code: 'identityCredentialRejected' });
			return reply.code(204).send();
		}
	);
}
