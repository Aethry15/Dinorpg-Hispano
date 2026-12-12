import { BANK_EXCHANGE_RATE_JOB_KEY } from '@dinorpg/core/models/bank/constants.js';
import { GAME_RULES_ACCEPTANCE_REQUIRED_CODE, GAME_RULES_VERSION } from '@dinorpg/core/models/game/gameRules.js';
import { GAME_LOG_MAINTENANCE_JOB_KEY } from '@dinorpg/core/models/gamelog/constants.js';
import { MARKET_EXPIRATION_JOB_KEY } from '@dinorpg/core/models/market/constants.js';
import { UserRole } from '@dinorpg/core/models/user/userRole.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import fCookie from '@fastify/cookie';
import cors from '@fastify/cors';
import fjwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUI from '@fastify/swagger-ui';
import { randomUUID } from 'crypto';
import Fastify, { FastifyError, FastifyReply, FastifyRequest, LogController } from 'fastify';
import {
	hasZodFastifySchemaValidationErrors,
	jsonSchemaTransform,
	jsonSchemaTransformObject,
	serializerCompiler,
	validatorCompiler,
	type ZodTypeProvider
} from 'fastify-type-provider-zod';

import { adminRoutes } from './Admin/Routes/admin.routes.js';
import type { AdmissionQaPolicy, OfficialAdmissionPolicy } from './Admission/admission.js';
import { admissionQaRoutes, officialAdmissionRoutes } from './Admission/routes.js';
import { verifyOfficialDeployment } from './config/officialDeployment.js';
import { bankRoutes } from './Bank/Routes/bank.routes.js';
import { clanRoutes } from './Clan/Routes/clan.routes.js';
import { clanBattleRoutes } from './Clan/Routes/clanBattle.routes.js';
import { CLAN_BATTLE_JOB_KEY, settleDueClanBattles } from './Clan/Service/clanBattle.service.js';
import { advanceClanChampionships } from './Clan/Service/clanChampionship.service.js';
import { loadConfig } from './config/config.js';
import gameConfig from './config/game.config.js';
import { ACCESS_TOKEN_COOKIE } from './config/cookie.js';
import { healthcheckResponseSchema } from './config/healthcheck.schema.js';
import { configRoutes } from './config/Routes/config.routes.js';
import { devourerRoutes } from './Devourer/Routes/devourer.routes.js';
import { loadDialogs } from './Dialog/Controller/dialog.registry.js';
import { dialogRoutes } from './Dialog/Routes/dialog.routes.js';
import { dinozRoutes } from './Dinoz/Routes/dinoz.routes.js';
import { dojoRoutes } from './Dojo/Routes/dojo.routes.js';
import { mtDungeonRoutes } from './Dungeon/Routes/mtDungeon.routes.js';
import { fightRoutes } from './Fight/Routes/fight.routes.js';
import { forcebrutRoutes } from './Forcebrut/Routes/forcebrutTournament.routes.js';
import { forumRoutes } from './Forum/Routes/forum.routes.js';
import { gatherRoutes } from './Gather/Routes/gather.routes.js';
import { inventoryRoutes } from './Inventory/Routes/inventory.routes.js';
import { ensureJobsExist } from './jobs/ensureJobs.js';
import { ensureSecretsExist } from './jobs/ensureSecrets.js';
import { devourerMidnightResetJob } from './jobs/handlers/devourerMidnightReset.js';
import { checkEventNews } from './jobs/handlers/eventNews.js';
import { expireDueMarketOffersJob } from './jobs/handlers/expireMarketOffers.js';
import { gameLogMaintenanceJob } from './jobs/handlers/gameLogMaintenance.js';
import { healFountainPearlDinozJob } from './jobs/handlers/healFountainPearlDinoz.js';
import { itinerantMerchantMoveJob } from './jobs/handlers/itinerantMerchantMove.js';
import { rechargeScalesJob } from './jobs/handlers/rechargeScales.js';
import { refreshBankExchangeRateJob } from './jobs/handlers/refreshBankExchangeRate.js';
import { resetDinozShopAtMidnight } from './jobs/handlers/resetDinozShop.js';
import { resetDojoChallenge } from './jobs/handlers/resetDojoChallenge.js';
import { startScheduler, type JobHandler } from './jobs/scheduler.js';
import { levelRoutes } from './Level/Routes/level.routes.js';
import { appDiscordClient } from './logger/appDiscordClient.js';
import { getMaintenanceMode } from './Maintenance/Controller/maintenance.controller.js';
import { maintenanceRoutes } from './Maintenance/Routes/maintenance.routes.js';
import { marketRoutes } from './Market/Routes/market.routes.js';
import { messagingRoutes } from './Messaging/Routes/messaging.routes.js';
import { missionsRoutes } from './Mission/Routes/mission.routes.js';
import { MonsterHuntManager } from './MonsterHunt/Controller/monsterHuntManager.controller.js';
import { newsRoutes } from './News/Routes/news.routes.js';
import { officialNewsRoutes } from './News/Routes/officialNews.routes.js';
import { officialEventSources } from './News/Service/officialEventNews.catalog.js';
import { withOfficialEventNews } from './News/Service/officialEventNews.service.js';
import { notificationRoutes } from './Notification/Routes/notification.routes.js';
import { prisma } from './prisma.js';
import { rankingRoutes } from './Ranking/Routes/ranking.routes.js';
import { reportRoutes } from './Report/Routes/report.routes.js';
import { roadmapRoutes } from './Roadmap/Routes/roadmap.routes.js';
import { shopRoutes } from './Shop/Routes/shop.routes.js';
import type { StaffQaPolicy } from './Staff/access.js';
import { staffQaRoutes } from './Staff/routes.js';
import { trainingCenterRoutes } from './TrainingCenter/Routes/trainingCenter.routes.js';
import { tutorialRoutes } from './Tutorial/Routes/tutorial.routes.js';
import { userRoutes } from './User/Routes/user.routes.js';
import type { AccountMail } from './User/Service/accountRecovery.service.js';
import { resolveOrdinarySession } from './User/Service/accountSession.service.js';
import { TournamentManager } from './utils/tournamentManager.js';
import version from './utils/version.js';
import { versionRoutes } from './Version/Routes/version.routes.js';

const cfg = loadConfig();

const GAME_RULES_EXEMPT_PATHS = new Set(['/api/users/me', '/api/users/me/rules/accept']);

export interface BuildServerOptions {
	startBackgroundJobs?: boolean;
	accountMail?: AccountMail;
	staffQa?: StaffQaPolicy;
	admissionQa?: AdmissionQaPolicy;
	official?: OfficialAdmissionPolicy;
	officialNewsSources?: unknown;
}

async function buildServer(options: BuildServerOptions = {}) {
	const { startBackgroundJobs = true, accountMail, staffQa, admissionQa, official } = options;
	const clanChampionshipEnabled = gameConfig.world.clanChampionshipEnabled === true;
	const publicBeta = Boolean(admissionQa?.publicBeta);
	const playerOnly = publicBeta || Boolean(official);
	if (official) {
		if (
			admissionQa ||
			staffQa ||
			!accountMail ||
			cfg.selfUrl.origin !== official.origin ||
			(official.registrationEnabled && (!/^[a-f\d]{64}$/u.test(official.documentsSha256 ?? '') || !official.siteKey))
		)
			throw new Error('Invalid official production options');
		await verifyOfficialDeployment(official.origin);
	}
	if (accountMail && !official && process.env.NODE_ENV !== 'test')
		throw new Error('Account mail transport is limited to isolated operation');
	if (staffQa && (process.env.NODE_ENV !== 'test' || startBackgroundJobs)) {
		throw new Error('Administrative TOTP routes require isolated QA without background jobs');
	}
	if (publicBeta && (staffQa || startBackgroundJobs || !accountMail || cfg.selfUrl.origin !== admissionQa?.origin)) {
		throw new Error('Public beta requires its isolated player-only server');
	}
	if (admissionQa && !publicBeta && (!staffQa || admissionQa.origin !== staffQa.origin)) {
		throw new Error('Admission routes require the isolated staff policy and matching origin');
	}
	const server = Fastify({
		logger: {
			level: process.env.LOG_LEVEL ?? 'info',
			redact: {
				paths: [
					'req.headers.authorization',
					'req.headers.cookie',
					'req.body.invitationCode',
					'res.headers["set-cookie"]'
				],
				censor: '[REDACTED]'
			}
		},
		logController: new LogController({
			disableRequestLogging: true
		}),
		trustProxy: true
	}).withTypeProvider<ZodTypeProvider>();
	server.addHook('onResponse', async (request, reply) => {
		const statusCode = reply.statusCode;
		const responseTime = Math.round(reply.elapsedTime);
		const pathname = request.url.split('?')[0];
		// Les appels réussis et rapides ne sont pas journalisés.
		if (statusCode < 400 && responseTime < 2000) {
			return;
		}
		const details = {
			category: 'http',
			method: request.method,
			path: pathname,
			statusCode,
			responseTime,
			requestId: request.id
		};
		if (statusCode >= 500) {
			request.log.error(details, 'HTTP server error');
		} else if (statusCode >= 400) {
			request.log.warn(details, 'HTTP client error');
		} else {
			request.log.warn(details, 'Slow HTTP request');
		}
	});
	//-------------------------------------------------------
	// Zod compilers
	//-------------------------------------------------------
	server.setValidatorCompiler(validatorCompiler);
	server.setSerializerCompiler(serializerCompiler);
	if (playerOnly) {
		server.addHook('onRequest', async (req, reply) => {
			if (!['GET', 'HEAD'].includes(req.method) && req.headers.origin !== (official?.origin ?? admissionQa?.origin)) {
				return reply.code(403).send({ code: 'originRejected' });
			}
		});
	}

	//-------------------------------------------------------
	// 1. CORS
	//-------------------------------------------------------
	server.register(cors, {
		origin: cfg.selfUrl.origin,
		credentials: true,
		methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
		allowedHeaders: ['Content-Type', 'Authorization']
	});
	//-------------------------------------------------------
	// Rate limiting
	//-------------------------------------------------------
	await server.register(rateLimit, {
		global: true,
		max: 1000,
		timeWindow: '1 minute',
		errorResponseBuilder: (request, context) => {
			const seconds = Math.max(1, Math.ceil(context.ttl / 1000));
			let code = 'Rate_limit_exceeded';
			if (request.url.startsWith('/api/users/login')) {
				code = 'Too_many_login_attempts';
			} else if (request.url.startsWith('/api/users/register')) {
				code = 'Too_many_registration_attempts';
			}
			return new ExpectedError(code, {
				statusCode: context.statusCode,
				params: {
					seconds: seconds
				}
			});
		}
	});
	//------------------------------------------------------
	// 2. Cookies (avant JWT)
	//------------------------------------------------------
	server.register(fCookie, {
		secret: cfg.secrets.cookie,
		hook: 'preHandler'
	});
	server.addHook('preHandler', async (req, reply) => {
		const DEVICE_COOKIE = cfg.secrets.deviceCookie;
		let deviceId = req.cookies?.[DEVICE_COOKIE];
		if (!deviceId || typeof deviceId !== 'string') {
			deviceId = randomUUID();
			reply.setCookie(DEVICE_COOKIE, deviceId, {
				path: '/',
				httpOnly: true,
				sameSite: 'lax',
				secure: cfg.isProduction || publicBeta,
				maxAge: 60 * 60 * 24 * 400
			});
		}
		(req as any).deviceId = deviceId;
	});
	//------------------------------------------------------
	// 3. JWT
	//------------------------------------------------------
	server.register(fjwt, {
		secret: cfg.secrets.jwt,
		cookie: {
			cookieName: 'access_token',
			signed: false
		}
	});
	//------------------------------------------------------
	// 4. Hook pour req.jwt
	//------------------------------------------------------
	server.addHook('preHandler', (req, reply, next) => {
		req.jwt = server.jwt;
		next();
	});
	//------------------------------------------------------
	// 5. Décorateur d’authentification
	//------------------------------------------------------
	server.decorate('authenticate', async (req: FastifyRequest, reply: FastifyReply) => {
		const token = req.cookies[ACCESS_TOKEN_COOKIE];
		if (!token) {
			return reply.status(401).send({ message: 'Authentication required' });
		}
		try {
			const session = await resolveOrdinarySession(token);
			if (!session) return reply.status(401).send({ message: 'Invalid token' });
			req.user = session;
			const requestPath = req.url.split('?')[0];
			const isGameRulesExempt = GAME_RULES_EXEMPT_PATHS.has(requestPath);
			if (!isGameRulesExempt && session.gameRulesAcceptedVersion !== GAME_RULES_VERSION) {
				return reply.status(403).send({
					code: GAME_RULES_ACCEPTANCE_REQUIRED_CODE,
					currentVersion: GAME_RULES_VERSION
				});
			}
		} catch (error) {
			return reply.status(401).send({ message: 'Invalid token' });
		}
	});
	server.decorate('noAuth', async (req: FastifyRequest, _reply: FastifyReply) => {
		try {
			const session = await resolveOrdinarySession(req.cookies[ACCESS_TOKEN_COOKIE]);
			if (session) req.user = session;
		} catch {
			return;
		}
	});
	server.decorate('admin', async (req: FastifyRequest, reply: FastifyReply) => {
		const role = (req.user as any)?.role as UserRole;
		if (role !== 'ADMIN' && role !== 'SUPER_ADMIN') {
			return reply.code(403).send({ message: 'Forbidden' });
		}
	});
	server.decorate('moderator', async (req: FastifyRequest, reply: FastifyReply) => {
		const role = (req.user as any)?.role as UserRole;
		if (role !== 'MODERATOR' && role !== 'ADMIN' && role !== 'SUPER_ADMIN') {
			return reply.code(403).send({ message: 'Forbidden' });
		}
	});
	if (playerOnly) {
		server.addHook('onRoute', route => {
			const handlers = Array.isArray(route.preHandler) ? route.preHandler : [route.preHandler];
			if (handlers.includes(server.admin) || handlers.includes(server.moderator)) {
				route.onRequest = async (_req, reply) => reply.code(404).send();
			}
		});
	}
	//------------------------------------------------------
	// 5.bis Maintenance mode
	//------------------------------------------------------
	function isMaintenanceAllowedPath(pathname: string) {
		return (
			pathname === '/api/maintenance' ||
			pathname.startsWith('/api/maintenance/') ||
			pathname === '/api/users/login' ||
			pathname === '/api/users/logout' ||
			pathname === '/api/users/logout/all' ||
			pathname === '/api/users/me' ||
			pathname === '/api/users/me/rules/accept' ||
			pathname.startsWith('/api/version') ||
			pathname.startsWith('/docs') ||
			pathname === '/healthcheck'
		);
	}
	server.addHook('preHandler', async (req, reply) => {
		const pathname = req.url.split('?')[0];
		if (!pathname.startsWith('/api/')) {
			return;
		}
		if (isMaintenanceAllowedPath(pathname)) {
			return;
		}
		const maintenance = await getMaintenanceMode();
		if (!maintenance.enabled) {
			return;
		}
		return reply.code(503).send({
			code: 'maintenance.enabled',
			message: 'Maintenance'
		});
	});
	//------------------------------------------------------
	// EXTRA : Multipart pour les uploads
	//------------------------------------------------------
	server.register(multipart, {
		limits: {
			fileSize: 1_000_000 // 1MB max
		}
	});
	//------------------------------------------------------
	// 6. Swagger
	//------------------------------------------------------
	await server.register(swagger, {
		openapi: {
			openapi: '3.1.0',
			info: {
				title: 'DinoRPG API',
				description: 'API documentation',
				version: version
			},
			tags: [
				{ name: 'Users', description: 'User account and profile' },
				{ name: 'Inventory', description: 'Player inventory management' },
				{ name: 'Bank', description: 'Dinoland bank' },
				{ name: 'Dinoz', description: 'Dinoz actions and management' },
				{ name: 'Level', description: 'Level progression and skill learning' },
				{ name: 'Fight', description: 'Fight system' },
				{ name: 'Gather', description: 'Resource gathering actions' },
				{ name: 'Shop', description: 'Shops and purchases' },
				{ name: 'Ranking', description: 'Player rankings and leaderboard' },
				{ name: 'News', description: 'News endpoints' },
				{ name: 'Forum', description: 'Forum topics, messages and moderation' },
				{ name: 'Roadmap', description: 'Public roadmap endpoints' },
				{ name: 'CEF', description: 'Fosselave training center' },
				{ name: 'Admin', description: 'Administration endpoints' }
			]
		},
		transform: jsonSchemaTransform,
		transformObject: jsonSchemaTransformObject
	});
	if (!playerOnly)
		await server.register(swaggerUI, {
			routePrefix: '/docs',
			uiConfig: {
				docExpansion: 'full',
				deepLinking: false
			},
			staticCSP: true,
			transformStaticCSP: header => header
		});
	//------------------------------------------------------
	// 7. Healthcheck
	//------------------------------------------------------
	server.get(
		'/healthcheck',
		{
			schema: {
				response: {
					200: healthcheckResponseSchema
				}
			}
		},
		async () => ({ status: 'OK' })
	);
	//------------------------------------------------------
	// 8. Dialog registry
	//------------------------------------------------------
	loadDialogs();
	//------------------------------------------------------
	// 9. Routes
	//------------------------------------------------------
	server.register(configRoutes, { prefix: 'api' });
	server.register(userRoutes, {
		prefix: 'api/users',
		accountMail,
		admission: Boolean(admissionQa),
		publicBeta,
		official
	});
	if (admissionQa) server.register(admissionQaRoutes, { prefix: 'api/admission', policy: admissionQa });
	if (official) server.register(officialAdmissionRoutes, { prefix: 'api/admission', policy: official });
	server.register(rankingRoutes, { prefix: 'api/ranking' });
	server.register(inventoryRoutes, { prefix: 'api/inventory' });
	server.register(shopRoutes, { prefix: 'api/shop' });
	server.register(bankRoutes, { prefix: 'api/bank' });
	server.register(dinozRoutes, { prefix: 'api/dinoz' });
	server.register(mtDungeonRoutes, { prefix: 'api/dungeon/mt' });
	server.register(fightRoutes, { prefix: 'api/fight' });
	server.register(levelRoutes, { prefix: 'api/level' });
	server.register(gatherRoutes, { prefix: 'api/gather' });
	const newsSources = official ? officialEventSources.parse(options.officialNewsSources ?? []) : [];
	if (official) server.register(officialNewsRoutes, { prefix: 'api/news', sources: newsSources });
	else server.register(newsRoutes, { prefix: 'api/news' });
	server.register(roadmapRoutes, { prefix: 'api/roadmap' });
	server.register(dialogRoutes, { prefix: 'api/dialog' });
	if (!playerOnly) server.register(adminRoutes, { prefix: 'api/admin' });
	if (staffQa)
		server.register(staffQaRoutes, { prefix: 'api/staff', policy: staffQa, admission: Boolean(admissionQa) });
	server.register(missionsRoutes, { prefix: 'api/missions' });
	server.register(messagingRoutes, { prefix: 'api/messaging' });
	server.register(reportRoutes, { prefix: 'api/reports' });
	server.register(trainingCenterRoutes, { prefix: 'api/cef' });
	server.register(marketRoutes, { prefix: 'api/market' });
	server.register(forcebrutRoutes, { prefix: 'api/forcebrut' });
	server.register(clanRoutes, { prefix: 'api/clan' });
	if (clanChampionshipEnabled) server.register(clanBattleRoutes, { prefix: 'api/clan-battle' });
	server.register(devourerRoutes, { prefix: 'api/devourer' });
	server.register(dojoRoutes, { prefix: 'api/dojo' });
	server.register(forumRoutes, { prefix: 'api/forum', playerModeration: playerOnly });
	server.register(notificationRoutes, { prefix: 'api/notifications' });
	server.register(tutorialRoutes, { prefix: 'api/tutorial' });
	server.register(maintenanceRoutes, { prefix: 'api/maintenance' });
	server.register(versionRoutes, { prefix: 'api' });
	//------------------------------------------------------
	// 10. Scheduler
	//------------------------------------------------------
	if (startBackgroundJobs) {
		await ensureJobsExist(clanChampionshipEnabled);
		await ensureSecretsExist(server.log);
		const eventJobs: Record<string, JobHandler> = {
			'check-event-news': () => checkEventNews(),
			...TournamentManager.HANDLERS,
			...MonsterHuntManager.HANDLERS
		};
		const eventHandlers = official
			? Object.fromEntries(
					Object.entries(eventJobs).map(([key, handler]) => [key, () => withOfficialEventNews(newsSources, handler)])
				)
			: eventJobs;
		const stopScheduler = startScheduler(
			{
				'reset-dinoz-shop': resetDinozShopAtMidnight,
				'devourer-midnight-reset': devourerMidnightResetJob,
				'itinerant-merchant-move': () => itinerantMerchantMoveJob(server.log),
				'heal-fountain-pearl-dinoz': async () => {
					const result = await healFountainPearlDinozJob();
					server.log.info(
						{
							healedCount: result.healedCount
						},
						'[jobs] heal-fountain-pearl-dinoz processed'
					);
				},
				'recharge-magic-scales': async () => {
					const result = await rechargeScalesJob();
					server.log.info(result, '[jobs] recharge-magic-scales processed');
				},
				[MARKET_EXPIRATION_JOB_KEY]: () => expireDueMarketOffersJob(server.log),
				[GAME_LOG_MAINTENANCE_JOB_KEY]: () => gameLogMaintenanceJob(server.log),
				[BANK_EXCHANGE_RATE_JOB_KEY]: () => refreshBankExchangeRateJob(),
				'reset-dojo-challenge': () => resetDojoChallenge(),
				...(clanChampionshipEnabled && {
					[CLAN_BATTLE_JOB_KEY]: async () => {
						await settleDueClanBattles();
						await advanceClanChampionships();
					}
				}),
				...eventHandlers
			},
			server.log
		);
		server.addHook('onClose', async () => {
			stopScheduler();
		});
	}
	//------------------------------------------------------
	// EXTRA: Tests
	//------------------------------------------------------
	if (!official)
		server.post('/test-upload', async (req, reply) => {
			const file = await req.file();
			console.log('UPLOAD:', {
				filename: file?.filename,
				mimetype: file?.mimetype,
				truncated: file?.file.truncated
			});
			reply.send({ ok: true });
		});
	if (!official)
		server.get('/debug-device', async req => {
			return {
				cookieIn: req.cookies?.dz_device ?? null,
				deviceId: (req as FastifyRequest & { deviceId?: string }).deviceId ?? null,
				ip: req.ip
			};
		});
	//------------------------------------------------------
	// EXTRA: Errors
	//------------------------------------------------------
	server.setErrorHandler((err, req, reply) => {
		// 1) Erreurs "attendues"
		if (err instanceof ExpectedError) {
			return reply.code(err.statusCode).send({
				code: err.code,
				message: err.message,
				params: err.params ?? {}
			});
		}
		// 2) Erreurs Fastify / validation
		if (hasZodFastifySchemaValidationErrors(err)) {
			const firstValidation = err.validation[0];
			const isCustomCode =
				typeof firstValidation?.message === 'string' &&
				/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(firstValidation.message);
			const code = isCustomCode ? firstValidation.message : 'request.invalid';
			return reply.code(400).send({
				code,
				message: firstValidation?.message ?? err.message,
				params: (firstValidation?.params as Record<string, unknown> | undefined) ?? {},
				errors: err.validation
			});
		}
		const fe = err as FastifyError;
		if (typeof fe?.statusCode === 'number') {
			return reply.code(fe.statusCode).send({
				code: 'request.invalid',
				message: fe.message
			});
		}
		// 3) Fallback 500
		const errorId = randomUUID();
		req.log.error(official ? { errorId } : { err, errorId }, 'Unhandled server error');
		if (!official)
			appDiscordClient.sendError(err, {
				scope: 'server.errorHandler',
				errorId,
				req,
				reply
			});
		return reply.code(500).send({
			code: 'server.internalError',
			message: 'Internal Server Error',
			errorId
		});
	});
	return server;
}

export default buildServer;
