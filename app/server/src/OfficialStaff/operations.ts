import { randomUUID } from 'node:crypto';

import { FORUM_MAX_MESSAGES } from '@dinorpg/core/models/forum/forum.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';
import { z } from 'zod';

import type { Prisma, StaffIdentity } from '../../../prisma/index.js';
import type { StaffAccess } from '../Staff/access.js';

const category = z.enum(['QUESTIONS', 'GAME', 'CLANS', 'CHAOS']);
const language = z.enum(['ES', 'FR', 'EN', 'DE']);
const ref = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{2,159}$/u);
const incident = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{2,63}$/u);
const id = z.uuid();
const positive = z.number().int().min(1).max(2_147_483_647);
const reason = z.string().trim().min(3).max(500);

export const compensationInput = z.strictObject({
	incident, userId: id, evidenceRef: ref, cause: z.literal('VERIFIED_OUTAGE'),
	unit: z.enum(['GOLD', 'DAILY_TICKET']), amount: positive
});
export const compensationPolicies = z.record(incident, z.strictObject({
	reference: ref, unit: z.enum(['GOLD', 'DAILY_TICKET']), amount: positive,
	startsAt: z.iso.datetime(), endsAt: z.iso.datetime()
}).refine(value => Date.parse(value.startsAt) < Date.parse(value.endsAt)));
type Policies = z.infer<typeof compensationPolicies>;

export const forumAction = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.enum(['close', 'reopen', 'pin', 'unpin']), topicId: positive, reason }),
	z.strictObject({ kind: z.literal('move'), topicId: positive, destination: category, reason }),
	z.strictObject({ kind: z.enum(['hide', 'restore', 'warn']), topicId: positive, messageId: positive, reason }),
	z.strictObject({ kind: z.enum(['resolve-report', 'reject-report']), topicId: positive, reportId: positive, reason }),
	z.strictObject({ kind: z.literal('suspend'), topicId: positive, messageId: positive, until: z.iso.datetime(), reason })
]);
export const forumScope = z.strictObject({ staffId: id, category, language, enabled: z.boolean(), reason });

type Tx = Prisma.TransactionClient;
type Scope = { category: z.infer<typeof category>; language: z.infer<typeof language> };

export function forumLanguage(title: string) {
	const match = /^\[(ES|FR|EN|DE)\] .+/u.exec(title.trim());
	return match ? language.parse(match[1]) : null;
}

async function audit(tx: Tx, actor: StaffIdentity, event: string, target: string, after: Prisma.InputJsonObject) {
	await tx.adminAuditEvent.create({ data: {
		actorId: actor.id, actorRole: actor.role, category: 'SECURITY', capability: event.startsWith('FORUM_') ? 'FORUM_MODERATION' : 'OUTAGE_COMPENSATION',
		event, target, result: 'APPLIED', after
	} });
}

async function mayModerate(tx: Tx, staffId: string, scope: Scope) {
	const [grant] = await tx.$queryRaw<{ exists: boolean }[]>`SELECT EXISTS (
		SELECT 1 FROM "ForumStaffScope" WHERE "staffId" = ${staffId}::uuid
		AND category = ${scope.category}::"ForumCategory" AND language = ${scope.language})`;
	return grant.exists;
}

async function lockForumPosting(tx: Tx, userId: string) {
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}::uuid::text, 832107))`;
}

export async function requireForumPosting(tx: Tx, userId: string) {
	await lockForumPosting(tx, userId);
	const [row] = await tx.$queryRaw<{ exists: boolean }[]>`SELECT EXISTS (
		SELECT 1 FROM "ForumRestriction" WHERE "userId" = ${userId}::uuid AND "expiresAt" > clock_timestamp())`;
	if (row.exists) throw new ExpectedError('forum.moderation.postingSuspended', { statusCode: 403 });
}

export function createOfficialStaffOperations(
	access: StaffAccess,
	policies: Policies,
	campaign: 'official-registration' | 'closed-beta' = 'official-registration'
) {
	return {
		proposeCompensation(token: string, input: unknown) {
			const data = compensationInput.parse(input);
			const policy = policies[data.incident];
			if (!policy || policy.unit !== data.unit || policy.amount !== data.amount) return Promise.resolve(null);
			return access.withSession(token, async (tx, actor, _session, now) => {
				if (actor.role !== 'STAFF_ADMIN' || new Date(policy.endsAt) > now) return null;
				const entryId = randomUUID();
				const [entry] = await tx.$queryRaw<{ id: string }[]>`INSERT INTO "CompensationEntry"
					(id, incident, "userId", "evidenceRef", "policyRef", unit, amount, "proposerId")
					SELECT ${entryId}::uuid, ${data.incident}, r."userId", ${data.evidenceRef}, ${policy.reference},
					${data.unit}, ${data.amount}, ${actor.id}::uuid FROM "BetaAdmissionReceipt" r
					WHERE r."campaignId" = ${campaign} AND r."userId" = ${data.userId}::uuid
					AND r."grantedAt" < ${new Date(policy.endsAt)}
					ON CONFLICT (incident, "userId") DO NOTHING RETURNING id`;
				if (!entry) return null;
				await audit(tx, actor, 'COMPENSATION_PROPOSED', entryId, { ...data, policyRef: policy.reference });
				return entry.id;
			});
		},
		readCompensation(token: string, value: unknown) {
			const entryId = id.parse(value);
			return access.withSession(token, async (tx, actor) => {
				if (actor.role !== 'STAFF_OWNER') return null;
				const [entry] = await tx.$queryRaw<{ id: string; incident: string; userId: string; evidenceRef: string;
					policyRef: string; unit: string; amount: number; deliveredAt: Date | null }[]>`
					SELECT id, incident, "userId", "evidenceRef", "policyRef", unit, amount, "deliveredAt"
					FROM "CompensationEntry" WHERE id = ${entryId}::uuid`;
				return entry ?? null;
			});
		},
		approveCompensation(token: string, value: unknown) {
			const entryId = id.parse(value);
			return access.withSession(token, async (tx, actor) => {
				if (actor.role !== 'STAFF_OWNER') return null;
				const [entry] = await tx.$queryRaw<{ incident: string; policyRef: string; unit: string; amount: number }[]>`
					SELECT incident, "policyRef", unit, amount FROM "CompensationEntry" WHERE id = ${entryId}::uuid`;
				const policy = entry && policies[entry.incident];
				if (!policy || entry.policyRef !== policy.reference || entry.unit !== policy.unit || entry.amount !== policy.amount) return null;
				const [outcome] = await tx.$queryRaw<{ delivered: boolean }[]>`
					SELECT dino_deliver_compensation(${entryId}::uuid, ${actor.id}::uuid) AS delivered`;
				return outcome.delivered ? entryId : null;
			});
		},
		setForumScope(token: string, input: unknown) {
			const data = forumScope.parse(input);
			return access.withSession(token, async (tx, actor) => {
				if (actor.role !== 'STAFF_OWNER') return null;
				const [moderator] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "StaffIdentity"
					WHERE id = ${data.staffId}::uuid AND role = 'STAFF_MODERATOR' AND state <> 'DISABLED' FOR UPDATE`;
				if (!moderator) return null;
				const count = data.enabled
					? await tx.$executeRaw`INSERT INTO "ForumStaffScope" ("staffId", category, language)
						VALUES (${data.staffId}::uuid, ${data.category}::"ForumCategory", ${data.language}) ON CONFLICT DO NOTHING`
					: await tx.$executeRaw`DELETE FROM "ForumStaffScope" WHERE "staffId" = ${data.staffId}::uuid
						AND category = ${data.category}::"ForumCategory" AND language = ${data.language}`;
				if (count !== 1) return null;
				await audit(tx, actor, 'FORUM_SCOPE_CHANGED', data.staffId, data);
				return true;
			});
		},
		moderate(token: string, input: unknown) {
			const data = forumAction.parse(input);
			return access.withSession(token, async (tx, actor, _session, now) => {
				if (actor.role !== 'STAFF_MODERATOR') return null;
				const [topic] = await tx.$queryRaw<{ title: string; category: Scope['category']; messageCount: number }[]>`
					SELECT title, category, "messageCount" FROM forum_topic WHERE id = ${data.topicId} FOR UPDATE`;
				const lang = topic && forumLanguage(topic.title);
				if (!lang || !(await mayModerate(tx, actor.id, { category: topic.category, language: lang }))) return null;
				const changed = await applyForumAction(tx, actor, data, { category: topic.category, language: lang }, topic.messageCount, now);
				if (!changed) return null;
				await audit(tx, actor, 'FORUM_ACTION', String(data.topicId), { ...data, language: lang, category: topic.category });
				return true;
			});
		}
	};
}

async function applyForumAction(tx: Tx, actor: StaffIdentity, data: z.infer<typeof forumAction>, scope: Scope, count: number, now: Date) {
	const { topicId, kind } = data;
	if (kind === 'close' || kind === 'reopen') {
		if (kind === 'reopen' && count >= FORUM_MAX_MESSAGES) return false;
		return await tx.$executeRaw`UPDATE forum_topic SET "isClosed" = ${kind === 'close'}, "updatedAt" = ${now}
			WHERE id = ${topicId} AND "isClosed" <> ${kind === 'close'}` === 1;
	}
	if (kind === 'pin' || kind === 'unpin') return await tx.$executeRaw`UPDATE forum_topic
		SET "isPinned" = ${kind === 'pin'}, "updatedAt" = ${now}
		WHERE id = ${topicId} AND "isPinned" <> ${kind === 'pin'}` === 1;
	if (kind === 'move') {
		if (!(await mayModerate(tx, actor.id, { ...scope, category: data.destination }))) return false;
		return await tx.$executeRaw`UPDATE forum_topic SET category = ${data.destination}::"ForumCategory", "updatedAt" = ${now}
			WHERE id = ${topicId} AND category <> ${data.destination}::"ForumCategory"` === 1;
	}
	if ('reportId' in data) return await tx.$executeRaw`UPDATE official_forum_report_review
		SET status = ${kind === 'resolve-report' ? 'RESOLVED' : 'REJECTED'}::"ReportStatus"
		WHERE id = ${data.reportId} AND status = 'PENDING' AND "reportedForumTopicId" = ${topicId}
		AND "reportedForumMessageId" IN (SELECT id FROM forum_message WHERE "topicId" = ${topicId})` === 1;
	if (!('messageId' in data)) return false;
	if (kind === 'hide') return await tx.$executeRaw`UPDATE forum_message
		SET "deletedAt" = ${now}, "deletedById" = NULL, "deletedByName" = 'Moderación', "deletionKind" = 'MODERATION',
			"deletionReason" = ${data.reason}, "updatedAt" = ${now}
		WHERE id = ${data.messageId} AND "topicId" = ${topicId} AND "deletedAt" IS NULL` === 1;
	if (kind === 'restore') return await tx.$executeRaw`UPDATE forum_message
		SET "deletedAt" = NULL, "deletedById" = NULL, "deletedByName" = NULL, "deletionKind" = NULL,
			"deletionReason" = NULL, "updatedAt" = ${now}
		WHERE id = ${data.messageId} AND "topicId" = ${topicId} AND "deletionKind" = 'MODERATION'` === 1;
	const [message] = await tx.$queryRaw<{ authorId: string | null }[]>`
		SELECT "authorId" FROM forum_message WHERE id = ${data.messageId} AND "topicId" = ${topicId}`;
	if (!message?.authorId) return false;
	if (kind === 'warn') return true; // The warning is recorded in the audited history.
	if (kind !== 'suspend') return false;
	const until = new Date(data.until);
	if (until <= now) return false;
	// Do not wait behind a concurrent post already holding the author lock while we hold the topic lock.
	const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
		SELECT pg_try_advisory_xact_lock(hashtextextended(${message.authorId}::uuid::text, 832107)) AS locked`;
	if (!lock.locked) return false;
	return await tx.$executeRaw`INSERT INTO "ForumRestriction" ("userId", "expiresAt") VALUES (${message.authorId}::uuid, ${until})
		ON CONFLICT ("userId") DO UPDATE SET "expiresAt" = EXCLUDED."expiresAt"
		WHERE "ForumRestriction"."expiresAt" < EXCLUDED."expiresAt"` === 1;
}
