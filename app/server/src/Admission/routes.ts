import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { prisma } from '../prisma.js';
import { verifyStaffQaDestination } from '../Staff/routes.js';
import { createUserSchema } from '../User/Schema/user.schema.js';
import {
	admissionDocuments,
	admissionLanguages,
	type AdmissionQaPolicy,
	createAdmission,
	type OfficialAdmissionPolicy
} from './admission.js';
import { REGISTRATION_CODE_LENGTH } from './registrationCode.js';

const language = z.enum(admissionLanguages);
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const challenge = z.string().min(1).max(2048);
const legacyConfirmation = z.object({ token: opaque }).strict();
const shortConfirmation = z
	.object({
		handle: opaque,
		code: z
			.string()
			.length(REGISTRATION_CODE_LENGTH)
			.regex(/^[0-9]+$/)
	})
	.strict();
const form = createUserSchema
	.extend({
		email: z.email().max(254),
		documentSetId: z.uuid(),
		language,
		invitationCode: z.string().min(1).max(36).optional(),
		challenge: challenge.optional(),
		codeLength: z.literal(REGISTRATION_CODE_LENGTH).optional(),
		confirmAdult: z.literal(true).optional(),
		acceptTerms: z.literal(true),
		acceptPrivacy: z.literal(true),
		acceptBeta: z.literal(true),
		acceptRules: z.literal(true)
	})
	.strict();

export async function verifyPublicBetaDestination(origin: string) {
	const destination = new URL(process.env.DATABASE_URL ?? '');
	const label = process.env.BETA_PUBLIC_CLUSTER;
	const privateDeployment = process.env.DINOLEGADO_INTERSERVER_PRIVATE === '1';
	const port = privateDeployment ? Number(process.env.BETA_PUBLIC_DB_PORT ?? 5432) : 55453;
	if (
		process.env.NODE_ENV !== 'test' ||
		!/^beta_public_[a-f0-9]{12}$/.test(label ?? '') ||
		origin !== 'https://beta.dinolegado.com' ||
		!Number.isInteger(port) ||
		port < 1 ||
		port > 65535 ||
		destination.hostname !== '127.0.0.1' ||
		destination.port !== String(port) ||
		destination.pathname !== '/dinolegado_beta' ||
		destination.username !== 'beta_public_app'
	)
		throw new Error('Public beta requires its dedicated local destination');
	const [identity] = await prisma.$queryRaw<{ valid: boolean }[]>`
		SELECT current_database() = 'dinolegado_beta' AND host(inet_server_addr()) = '127.0.0.1'
			AND inet_server_port() = ${port}
			AND CASE WHEN ${privateDeployment} THEN
				(SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = current_database()) = ${label}
				AND current_setting('server_version_num')::int BETWEEN 160016 AND 169999
				AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
				AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user))
			ELSE current_setting('cluster_name') = ${label} END
			AND current_user = 'beta_public_app' AND session_user = current_user
			AND EXISTS (SELECT FROM pg_roles WHERE rolname = current_user AND NOT rolsuper
				AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) AS valid`;
	if (!identity?.valid) throw new Error('Public beta database identity does not match');
}

export async function admissionQaRoutes(app: FastifyInstance, { policy }: { policy: AdmissionQaPolicy }) {
	if (policy.publicBeta) await verifyPublicBetaDestination(policy.origin);
	else await verifyStaffQaDestination(policy);
	registerAdmission(app, policy);
}

export async function officialAdmissionRoutes(app: FastifyInstance, { policy }: { policy: OfficialAdmissionPolicy }) {
	registerAdmission(app, policy, policy);
}

function registerAdmission(app: FastifyInstance, policy: AdmissionQaPolicy, official?: OfficialAdmissionPolicy) {
	const challengeProvider = official ?? policy.publicBeta;
	const admission = createAdmission(policy, official);
	const clientOrigin = (req: { ip: string; raw: { socket: { remoteAddress?: string } } }) =>
		challengeProvider ? req.ip : req.raw.socket.remoteAddress!;
	const passesChallenge = (token: string | undefined, ip: string) =>
		!challengeProvider || (token ? challengeProvider.verifyChallenge(token, ip) : false);

	app.addHook('onRequest', async (request, reply) => {
		reply.header('Cache-Control', 'private, no-store');
		reply.header('Referrer-Policy', 'no-referrer');
		if (
			request.raw.socket.remoteAddress !== '127.0.0.1' ||
			(request.method === 'POST' &&
				(request.headers.origin !== policy.origin || (official && !official.registrationEnabled)))
		) {
			return reply.code(403).send({ code: 'admissionUnavailable' });
		}
	});
	app.setErrorHandler((_error, _request, reply) => reply.code(503).send({ code: 'admissionUnavailable' }));
	app.get('/documents', async (req, reply) => {
		const query = z.object({ language }).strict().safeParse(req.query);
		const docs = query.success ? await admissionDocuments(query.data.language, false, official) : null;
		if (!docs) return reply.code(403).send({ code: 'admissionUnavailable' });
		if (challengeProvider) {
			return reply.send({
				...docs,
				challengeSiteKey: challengeProvider.siteKey,
				minimumAge: 18,
				...(official ? { codeLength: REGISTRATION_CODE_LENGTH } : {})
			});
		}
		return reply.send(policy.invitationKey ? { ...docs, invitationRequired: true } : docs);
	});
	if (challengeProvider) {
		app.get('/policies', async (req, reply) => {
			const query = z.object({ language }).strict().safeParse(req.query);
			const docs = query.success ? await admissionDocuments(query.data.language, true, official) : null;
			return docs ? reply.send(docs) : reply.code(404).send({ code: 'admissionUnavailable' });
		});
	}
	app.post('/request', async (req, reply) => {
		const body = form.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: 'admissionInvalid' });
		if (challengeProvider && (body.data.invitationCode !== undefined || body.data.confirmAdult !== true))
			return reply.code(400).send({ code: 'admissionInvalid' });
		if (!(await passesChallenge(body.data.challenge, req.ip)))
			return reply.code(403).send({ code: 'admissionUnavailable' });
		const result = await admission.request(body.data, clientOrigin(req));
		if (result.status === 'limited') return reply.code(429).send({ code: 'admissionWait' });
		if (result.status === 'unavailable') return reply.code(403).send({ code: 'admissionUnavailable' });
		reply.code(202).send({ handle: result.handle });
		if (result.message) void policy.mail(result.message).catch(() => req.log.warn('Admission mail failed'));
		return reply;
	});
	app.post('/reissue', async (req, reply) => {
		const body = z.object({ handle: opaque, challenge: challenge.optional() }).strict().safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: 'admissionInvalid' });
		if (!(await passesChallenge(body.data.challenge, req.ip)))
			return reply.code(403).send({ code: 'admissionUnavailable' });
		const message = await admission.reissue(body.data.handle, clientOrigin(req));
		reply.code(202).send({ accepted: true });
		if (message) void policy.mail(message).catch(() => req.log.warn('Admission mail failed'));
		return reply;
	});
	app.post('/confirm', async (req, reply) => {
		const body = (official ? z.union([legacyConfirmation, shortConfirmation]) : legacyConfirmation).safeParse(req.body);
		const confirmed =
			body.success &&
			('token' in body.data
				? await admission.confirm(body.data.token)
				: await admission.confirm(body.data.code, body.data.handle));
		if (!confirmed) return reply.code(403).send({ code: 'admissionUnavailable' });
		return reply.send({ confirmed: true });
	});
}
