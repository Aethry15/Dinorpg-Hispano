/**
 * Remastered transport (JSON). This is NOT MT's historical Haxe Serializer.
 * Combat endpoints accept only revision/token; never outcome or monsters.
 */
import { normalizeMtDungeonLanguage } from '@dinorpg/core/models/dungeon/dungeon.catalog.js';
import { MtDungeonEncounterError } from '@dinorpg/core/models/dungeon/dungeon.encounter.js';
import { MtDungeonFightIntentError } from '@dinorpg/core/models/dungeon/dungeon.fight.js';
import { MtDungeonEvidenceError } from '@dinorpg/core/models/dungeon/dungeon.originalEvidence.js';
import { MtDungeonScenarioRewardError } from '@dinorpg/core/models/dungeon/dungeon.scenarioReward.js';
import { MtStageTransitionError } from '@dinorpg/core/models/dungeon/dungeon.stageTransition.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { isMonislDungeon, isMtDungeonSuspended } from '../mtDungeonSuspension.js';
import { loadOwnedMtDungeonRun } from '../Repository/prismaMtDungeonRun.repository.js';
import { evacuateDefeatedMtDungeon, MtDungeonDefeatError } from '../Service/mtDungeonDefeat.service.js';
import { getMtDungeonPendingEncounter } from '../Service/mtDungeonEncounter.service.js';
import {
	MtDungeonFightError,
	prepareMtDungeonFight,
	resolveMtDungeonFight
} from '../Service/mtDungeonFight.service.js';
import { MtDungeonGoldError } from '../Service/mtDungeonGold.service.js';
import {
	MtDungeonGuardianTrialError,
	prepareMtGuardianTrial,
	resolveMtGuardianTrial
} from '../Service/mtDungeonGuardianTrial.service.js';
import { MtDungeonHealError } from '../Service/mtDungeonHeal.service.js';
import { MtDungeonIrmaError, useMtDungeonIrma } from '../Service/mtDungeonIrma.service.js';
import { getMtDungeonJournal } from '../Service/mtDungeonJournal.service.js';
import { getMtDungeonOriginalPendingEvidence } from '../Service/mtDungeonOriginalEvidence.service.js';
import { projectMtDungeonFightResult, projectMtDungeonSession } from '../Service/mtDungeonPublicProjection.js';
import {
	getMtDungeonArchive,
	mtDungeonDependencies,
	MtDungeonEntryError,
	resolveMtDungeonAtLeaderPlace
} from '../Service/mtDungeonRuntime.service.js';
import {
	MtDungeonScenarioSettlementError,
	resolveMtDungeonScenarioReward
} from '../Service/mtDungeonScenarioReward.service.js';
import {
	moveMtDungeonToAdjacentStage,
	MtDungeonSessionError,
	openMtDungeonSession,
	submitMtDungeonCommands
} from '../Service/mtDungeonSession.service.js';
import { leaveSuspendedMtDungeon } from '../Service/mtDungeonSuspendedExit.service.js';
import { getMtDungeonCurrentView, getVisibleMtDungeonBlocks } from '../Service/mtDungeonView.service.js';
import {
	completeMtDungeonWorldExit,
	MtDungeonWorldExitError,
	MtDungeonWorldExitSettlementError
} from '../Service/mtDungeonWorldExit.service.js';

const leaderIdSchema = z.coerce.number().int().positive();
const noQuery = z.object({}).strict();
const startSchema = z.object({ leaderDinozId: z.number().int().positive() }).strict();
const oneCommandSchema = z
	.object({
		x: z.number().int().nonnegative(),
		y: z.number().int().nonnegative(),
		l: z.number().int().nonnegative(),
		dx: z.number().int().min(-1).max(1),
		dy: z.number().int().min(-1).max(1),
		dl: z.number().int().min(-1).max(1)
	})
	.strict()
	.refine((c: { dx: number; dy: number; dl: number }) => Math.abs(c.dx) + Math.abs(c.dy) + Math.abs(c.dl) <= 1);
const transitionSchema = z
	.object({ revision: z.number().int().nonnegative(), action: z.enum(['forward', 'backward']) })
	.strict();
const moveSchema = z
	.object({
		revision: z.number().int().nonnegative(),
		commands: z.array(oneCommandSchema).min(1).max(10)
	})
	.strict();

function publicSession(session: Awaited<ReturnType<typeof openMtDungeonSession>>) {
	const dungeonId = session.mapId.slice(0, session.mapId.lastIndexOf('_'));
	const stageCount = getMtDungeonArchive().definition(dungeonId).stages.length;
	return projectMtDungeonSession(session, stageCount);
}

function handleKnownError(error: unknown): { status: number; code: string } | null {
	if (error instanceof MtDungeonGoldError)
		return { status: error.code === 'stale-run' || error.code === 'pool-conflict' ? 409 : 422, code: error.code };
	if (error instanceof MtDungeonWorldExitError) return { status: 409, code: error.code };
	if (error instanceof MtDungeonWorldExitSettlementError)
		return { status: error.code === 'not-found' ? 404 : error.code === 'unknown-place' ? 422 : 409, code: error.code };
	if (error instanceof MtDungeonDefeatError)
		return { status: error.code === 'not-found' ? 404 : 409, code: error.code };
	if (error instanceof MtDungeonHealError) return { status: 409, code: error.code };
	if (error instanceof MtDungeonEvidenceError) return { status: 409, code: error.code };
	if (error instanceof MtDungeonScenarioRewardError) return { status: 409, code: error.code };
	if (error instanceof MtDungeonScenarioSettlementError) {
		const status = error.code === 'not-found' ? 404 : error.code === 'unsupported-original-reward' ? 422 : 409;
		return { status, code: error.code };
	}
	if (error instanceof MtDungeonFightIntentError) return { status: 409, code: error.code };
	if (error instanceof MtDungeonFightError) {
		const status =
			error.code === 'not-found'
				? 404
				: error.code === 'unknown-monster' || error.code === 'unsupported-guardian'
					? 422
					: 409;
		return { status, code: error.code };
	}
	if (error instanceof MtDungeonEntryError) return { status: 403, code: error.reason };
	if (error instanceof MtDungeonEncounterError) return { status: 409, code: error.code };
	if (error instanceof MtStageTransitionError) return { status: 409, code: error.code };
	if (error instanceof MtDungeonSessionError) {
		const status =
			error.code === 'not-found'
				? 404
				: error.code === 'conflict' ||
					  error.code === 'already-exists' ||
					  error.code === 'actions-exhausted' ||
					  error.code === 'party-defeated'
					? 409
					: 400;
		return { status, code: error.code };
	}
	return null;
}

export async function mtDungeonRoutes(app: FastifyInstance) {
	app.addHook('onRequest', async (_request, reply) => {
		reply.header('Cache-Control', 'private, no-store');
	});
	/** Real MT door guardian fight; never accepts monster list or combat result from HTTP. */
	app.post('/:leaderDinozId/guardian/fight/prepare', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ revision: z.number().int().nonnegative() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-guardian-request' });
		try {
			const result = await prepareMtGuardianTrial(
				{ userId: req.user.id, leaderDinozId: params.data },
				body.data.revision
			);
			return reply.send({ token: result.token });
		} catch (error) {
			if (error instanceof MtDungeonGuardianTrialError)
				return reply
					.code(error.code === 'not-found' ? 404 : error.code === 'unknown-monster' ? 422 : 409)
					.send({ code: error.code });
			throw error;
		}
	});
	app.post('/:leaderDinozId/guardian/fight/resolve', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ token: z.string().uuid() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-guardian-request' });
		try {
			const result = await resolveMtGuardianTrial({ userId: req.user.id, leaderDinozId: params.data }, body.data.token);
			return reply.send(projectMtDungeonFightResult(result));
		} catch (error) {
			if (error instanceof MtDungeonGuardianTrialError)
				return reply.code(error.code === 'not-found' ? 404 : 409).send({ code: error.code });
			throw error;
		}
	});

	/** Restore exactly one MT dungeon fight action per exhausted member, consuming physical Irma items. */
	app.post('/:leaderDinozId/actions/irma', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ revision: z.number().int().nonnegative() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-irma-request' });
		try {
			return reply.send(
				await useMtDungeonIrma({ userId: req.user.id, leaderDinozId: params.data }, body.data.revision)
			);
		} catch (error) {
			if (error instanceof MtDungeonIrmaError)
				return reply.code(error.code === 'not-found' ? 404 : 409).send({ code: error.code });
			throw error;
		}
	});

	/** Allow recovery of an already-defeated party from a pre-fix dungeon session. */
	app.post('/:leaderDinozId/defeat/evacuate', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ revision: z.number().int().nonnegative() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-evacuation-request' });
		try {
			return reply.send(
				await evacuateDefeatedMtDungeon({ userId: req.user.id, leaderDinozId: params.data }, body.data.revision)
			);
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	// Titles are catalog metadata. Narrative is tied to the owned expedition or a committed exit.
	app.get('/catalog', { preHandler: app.authenticate }, async (req, reply) => {
		const query = z
			.object({ lang: z.string().max(12).optional() })
			.strict()
			.safeParse(req.query);
		if (!query.success) return reply.code(400).send({ code: 'invalid-language' });
		const language = normalizeMtDungeonLanguage(query.data.lang);
		const archive = getMtDungeonArchive();
		return reply.send(
			archive.definitions().map(d => {
				const { definition, languageUsed } = archive.localizedDefinition(d.id, language);
				return {
					id: d.id,
					name: definition.name,
					suspended: isMtDungeonSuspended(d.id),
					languageUsed
				};
			})
		);
	});
	app.get('/:leaderDinozId/introduction', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const query = z
			.object({ lang: z.string().max(12).optional() })
			.strict()
			.safeParse(req.query);
		if (!params.success || !query.success) return reply.code(400).send({ code: 'invalid-introduction-request' });
		const owned = await loadOwnedMtDungeonRun({ userId: req.user.id, leaderDinozId: params.data });
		if (!owned) return reply.code(404).send({ code: 'not-found' });
		const dungeonId = owned.session.mapId.slice(0, owned.session.mapId.lastIndexOf('_'));
		const { definition, languageUsed } = getMtDungeonArchive().localizedDefinition(dungeonId, query.data.lang);
		return reply.send({ dungeonId, name: definition.name, text: definition.enter.text, languageUsed });
	});

	/** Authenticated, current-stage only: show the state of discovered MT blocks. */
	app.get('/:leaderDinozId/blocks', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		if (!params.success) return reply.code(400).send({ code: 'invalid-leader' });
		if (!noQuery.safeParse(req.query).success) return reply.code(400).send({ code: 'invalid-request' });
		const run = await mtDungeonDependencies().repository.load({ userId: req.user.id, leaderDinozId: params.data });
		if (!run) return reply.code(404).send({ code: 'not-found' });
		const cfg = getMtDungeonArchive().configuration(run.mapId);
		return reply.send({
			mapId: run.mapId,
			revision: run.revision,
			suspended: isMtDungeonSuspended(run.mapId),
			blocks: getVisibleMtDungeonBlocks(run, cfg)
		});
	});
	if (process.env.NODE_ENV === 'development') {
		/** Diagnostic MT facts about the already-triggered guardian/gold/heal tile.
		 * Not a loot or fight endpoint: cannot mark a flag or award anything.
		 */
		app.get('/:leaderDinozId/encounter/original-evidence', { preHandler: app.authenticate }, async (req, reply) => {
			const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
			if (!params.success) return reply.code(400).send({ code: 'invalid-leader' });
			try {
				const evidence = await getMtDungeonOriginalPendingEvidence({
					userId: req.user.id,
					leaderDinozId: params.data
				});
				if (evidence.kind === 'gold' && isMonislDungeon(evidence.mapId)) {
					const { rawMapValue: _rawMapValue, ...visible } = evidence;
					return reply.send(visible);
				}
				return reply.send(evidence);
			} catch (error) {
				const known = handleKnownError(error);
				if (known) return reply.code(known.status).send({ code: known.code });
				throw error;
			}
		});
	}
	/** Step 20G: only completed original scenarios; no hidden text or replayable rewards. */
	app.get('/:leaderDinozId/journal', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const query = z
			.object({ lang: z.string().max(12).optional() })
			.strict()
			.safeParse(req.query);
		if (!params.success || !query.success) return reply.code(400).send({ code: 'invalid-journal-request' });
		try {
			return reply.send(
				await getMtDungeonJournal({ userId: req.user.id, leaderDinozId: params.data }, query.data.lang)
			);
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	/** Only inspect the server-owned encounter the leader has just triggered. */
	app.get('/:leaderDinozId/encounter', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const query = z
			.object({ lang: z.string().max(12).optional() })
			.strict()
			.safeParse(req.query);
		if (!params.success || !query.success) return reply.code(400).send({ code: 'invalid-encounter-request' });
		try {
			const preview = await getMtDungeonPendingEncounter(
				{
					userId: req.user.id,
					leaderDinozId: params.data
				},
				query.data.lang
			);
			return reply.send(preview);
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});
	/** Stage 11: resolve a trusted MT text/chest/collection event atomically. */
	app.post('/:leaderDinozId/scenario/resolve', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z
			.object({
				revision: z.number().int().nonnegative(),
				lang: z.string().max(12).optional()
			})
			.strict()
			.safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-scenario-request' });
		try {
			const result = await resolveMtDungeonScenarioReward(
				{ userId: req.user.id, leaderDinozId: params.data },
				body.data.revision,
				body.data.lang
			);
			return reply.send({
				session: publicSession(result.session),
				message: result.message,
				languageUsed: result.languageUsed,
				reward: result.reward
			});
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	/** MT scenario battles: clients provide a revision, not monsters or a result. */
	app.post('/:leaderDinozId/fight/prepare', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ revision: z.number().int().nonnegative() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-fight-request' });
		try {
			const result = await prepareMtDungeonFight(
				{ userId: req.user.id, leaderDinozId: params.data },
				body.data.revision
			);
			return reply.send({ token: result.token });
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});
	app.post('/:leaderDinozId/fight/resolve', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ token: z.string().uuid() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-fight-request' });
		try {
			const result = await resolveMtDungeonFight({ userId: req.user.id, leaderDinozId: params.data }, body.data.token);
			return reply.send(projectMtDungeonFightResult(result));
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	/** Only current discovered tiles; never return whole map or hidden items. */
	app.get('/:leaderDinozId/view', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		if (!params.success) return reply.code(400).send({ code: 'invalid-leader' });
		if (!noQuery.safeParse(req.query).success) return reply.code(400).send({ code: 'invalid-request' });
		try {
			return reply.send(await getMtDungeonCurrentView({ userId: req.user.id, leaderDinozId: params.data }));
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});
	app.get('/:leaderDinozId', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		if (!params.success) return reply.code(400).send({ code: 'invalid-leader' });
		if (!noQuery.safeParse(req.query).success) return reply.code(400).send({ code: 'invalid-request' });
		const owned = await loadOwnedMtDungeonRun({ userId: req.user.id, leaderDinozId: params.data });
		if (!owned) return reply.code(404).send({ code: 'not-found' });
		const session = publicSession(owned.session);
		return reply.send({ ...session, ...(session.suspended ? { runId: owned.runId } : {}) });
	});

	app.post('/start', { preHandler: app.authenticate }, async (req, reply) => {
		const body = startSchema.safeParse(req.body);
		if (!body.success) return reply.code(400).send({ code: 'invalid-start' });
		const deps = mtDungeonDependencies();
		try {
			const dungeonId = await resolveMtDungeonAtLeaderPlace(getMtDungeonArchive(), {
				userId: req.user.id,
				leaderDinozId: body.data.leaderDinozId
			});
			const session = await openMtDungeonSession(
				deps,
				{ userId: req.user.id, leaderDinozId: body.data.leaderDinozId },
				`${dungeonId}_0`
			);
			return reply.code(201).send(publicSession(session));
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	app.post('/:leaderDinozId/suspended-exit', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z.object({ runId: z.uuid(), revision: z.number().int().nonnegative() }).strict().safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-suspended-exit-request' });
		const identity = { userId: req.user.id, leaderDinozId: params.data };
		return reply.send(await leaveSuspendedMtDungeon(identity, body.data.runId, body.data.revision));
	});

	/** Step 20H: canonical outside exit, with atomic progress and group relocation. */
	app.post('/:leaderDinozId/world/exit', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = z
			.object({ revision: z.number().int().nonnegative(), lang: z.string().max(12).optional() })
			.strict()
			.safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-world-exit-request' });
		try {
			return reply.send(
				await completeMtDungeonWorldExit(
					{ userId: req.user.id, leaderDinozId: params.data },
					body.data.revision,
					body.data.lang
				)
			);
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	app.post('/:leaderDinozId/transition', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = transitionSchema.safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-transition' });
		try {
			const session = await moveMtDungeonToAdjacentStage(
				mtDungeonDependencies(),
				{
					userId: req.user.id,
					leaderDinozId: params.data
				},
				body.data.action,
				body.data.revision
			);
			return reply.send(publicSession(session));
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});

	app.post('/:leaderDinozId/commands', { preHandler: app.authenticate }, async (req, reply) => {
		const params = leaderIdSchema.safeParse((req.params as { leaderDinozId: unknown }).leaderDinozId);
		const body = moveSchema.safeParse(req.body);
		if (!params.success || !body.success) return reply.code(400).send({ code: 'invalid-commands' });
		try {
			const result = await submitMtDungeonCommands(
				mtDungeonDependencies(),
				{
					userId: req.user.id,
					leaderDinozId: params.data
				},
				body.data.commands,
				body.data.revision
			);
			if (!result.ok)
				return reply.code(409).send({
					code: result.reason === 'scenario-blocked' ? 'blocked' : result.reason,
					commandIndex: result.commandIndex
				});
			return reply.send({
				ok: true,
				accepted: result.accepted,
				session: publicSession(result.session),
				blockedDoor: result.blockedDoor,
				requiredKey: result.blockedDoor === 'missing-key' ? result.requiredKey : undefined,
				goldAwarded: result.goldAwarded,
				walletGold: result.walletGold
			});
		} catch (error) {
			const known = handleKnownError(error);
			if (known) return reply.code(known.status).send({ code: known.code });
			throw error;
		}
	});
}
