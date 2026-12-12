import type { Prisma, StaffIdentity } from '../../../../prisma/index.js';
import { lockStaff, STAFF_REAUTH_MS, type StaffAccess } from '../../Staff/access.js';
import { editorialCommand, type EditorialCommand } from '../Schema/officialNews.schema.js';
import { officialNewsThumbnail, readOfficialNewsThumbnail, type OfficialNewsThumbnail } from './officialNewsThumbnail.js';

type Tx = Prisma.TransactionClient;
type Article = {
	id: number;
	category: string;
	revision: number;
	isPublished: boolean;
	publishedAt: Date | null;
	thumbnail: OfficialNewsThumbnail | null;
};
const editorialScope = { capability: 'NEWS_PUBLISH', scopeKind: 'OFFICIAL_NEWS', scopeKey: 'production' };

async function canEdit(tx: Tx, actor: StaffIdentity) {
	if (actor.role === 'STAFF_OWNER') return true;
	if (actor.role !== 'STAFF_ADMIN') return false;
	const [row] = await tx.$queryRaw<{ allowed: boolean }[]>`
		SELECT EXISTS (SELECT 1 FROM official_news_editor WHERE "staffId" = ${actor.id}::uuid) AS allowed`;
	return row.allowed;
}

async function audit(tx: Tx, actor: StaffIdentity, event: string, target: string, after: Prisma.InputJsonObject) {
	await tx.adminAuditEvent.create({
		data: {
			actorId: actor.id,
			actorRole: actor.role,
			category: 'SECURITY',
			capability: editorialScope.capability,
			event,
			target,
			result: 'APPLIED',
			after
		}
	});
}

async function changeEditor(tx: Tx, actor: StaffIdentity, action: Extract<EditorialCommand, { action: 'editor' }>) {
	if (actor.role !== 'STAFF_OWNER' || actor.id === action.staffId) return null;
	const editor = await lockStaff(tx, action.staffId);
	if (editor?.role !== 'STAFF_ADMIN' || editor.state !== 'ACTIVE') return null;
	const count = action.enabled
		? (
				await tx.staffPermissionScope.createMany({
					data: { staffId: editor.id, ...editorialScope },
					skipDuplicates: true
				})
			).count
		: await tx.$executeRaw`DELETE FROM official_news_editor WHERE "staffId" = ${editor.id}::uuid`;
	if (count !== 1) return null;
	await audit(tx, actor, 'NEWS_EDITOR_CHANGED', editor.id, { enabled: action.enabled });
	return { staffId: editor.id, enabled: action.enabled };
}

export function createOfficialNewsEditor(access: StaffAccess) {
	return (token: string | undefined, payload: unknown) => {
		const command = editorialCommand.parse(payload);
		return access.withSession(token, async (tx, actor, session, now) => {
			if (command.action === 'editor') return changeEditor(tx, actor, command);
			if (!(await canEdit(tx, actor))) return null;
			if (command.action === 'list')
				return tx.$queryRaw`
				SELECT n.id, n.slug, o.category, o.revision, n."isPublished", n."publishedAt"
				FROM "OfficialNews" o JOIN news n ON n.id = o."newsId" ORDER BY n.id DESC LIMIT 100`;
			if (command.action === 'create') {
				const [{ id }] = await tx.$queryRaw<{ id: number }[]>`
					INSERT INTO news (slug, "isPublished", "updatedAt") VALUES
					(${command.slug}, false, clock_timestamp() AT TIME ZONE 'UTC') RETURNING id`;
				await tx.$executeRaw`INSERT INTO "OfficialNews" ("newsId", category) VALUES (${id}, ${command.category})`;
				await audit(tx, actor, 'NEWS_DRAFT_CREATED', String(id), { revision: 0, category: command.category });
				return { id, revision: 0 };
			}
			// The article row is the common lock for edits, state changes and voting.
			const [article] = await tx.$queryRaw<
				Article[]
			>`SELECT n.id, o.category, o.revision, n."isPublished", n."publishedAt", ${officialNewsThumbnail} AS thumbnail
				FROM "OfficialNews" o JOIN news n ON n.id = o."newsId" WHERE n.id = ${command.id} FOR UPDATE OF n`;
			if (!article) return null;
			const translationsEditable = !article.isPublished || (article.publishedAt !== null && article.publishedAt <= now);
			if (command.action === 'preview') {
				await audit(tx, actor, 'NEWS_PREVIEWED', String(article.id), {
					lang: command.lang,
					revision: article.revision
				});
				return {
					...article,
					translationsEditable,
					lang: command.lang,
					draft: await tx.newsTranslation.findUnique({
						where: { newsId_lang: { newsId: article.id, lang: command.lang } },
						select: { title: true, content: true }
					}),
					poll: await tx.poll.findUnique({
						where: { newsId: article.id },
						select: {
							isActive: true,
							endAt: true,
							options: {
								orderBy: { sortOrder: 'asc' },
								select: {
									translations: {
										where: { lang: command.lang },
										select: { label: true }
									}
								}
							}
						}
					})
				};
			}
			if (command.revision !== article.revision) return null;
			if (
				command.action === 'translation' &&
				(!translationsEditable || (article.isPublished && +now - +session.issuedAt >= STAFF_REAUTH_MS))
			) {
				return null;
			}
			return applyEdit(tx, actor, article, command, now);
		});
	};
}

type Edit = Exclude<EditorialCommand, { action: 'create' | 'preview' | 'list' | 'editor' }>;
async function applyEdit(tx: Tx, actor: StaffIdentity, article: Article, command: Edit, now: Date) {
	const { id } = article;
	const details: Prisma.InputJsonObject = { revision: article.revision + 1 };
	let event: string;
	switch (command.action) {
		case 'withdraw':
			if (!article.isPublished) return null;
			Object.assign(details, { previousPublicationAt: article.publishedAt?.toISOString() ?? null });
			await tx.$executeRaw`UPDATE news SET "isPublished" = false, "publishedAt" = NULL,
				"updatedAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ${id}`;
			event = 'NEWS_WITHDRAWN';
			break;
		case 'publish': {
			if (article.isPublished || !(await tx.newsTranslation.count({ where: { newsId: id } }))) return null;
			const at = command.at ? new Date(command.at) : now;
			if (command.at && at <= now) return null;
			const poll = await tx.poll.findUnique({ where: { newsId: id }, select: { isActive: true, endAt: true } });
			if (poll?.isActive && poll.endAt <= at) return null;
			await tx.$executeRaw`UPDATE news SET "isPublished" = true, "publishedAt" = ${at.toISOString()}::timestamptz AT TIME ZONE 'UTC',
				"updatedAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ${id}`;
			Object.assign(details, { publicationAt: at.toISOString() });
			event = command.at ? 'NEWS_SCHEDULED' : 'NEWS_PUBLISHED';
			break;
		}
		case 'close-poll': {
			const { count } = await tx.poll.updateMany({ where: { newsId: id, isActive: true }, data: { isActive: false } });
			if (!count) return null;
			event = 'NEWS_POLL_CLOSED';
			break;
		}
		case 'translation': {
			const { lang, title, content } = command;
			await tx.$executeRaw`INSERT INTO news_translations ("newsId", lang, title, content, "updatedAt")
				VALUES (${id}, ${lang}::"Language", ${title}, ${content}, clock_timestamp() AT TIME ZONE 'UTC')
				ON CONFLICT ("newsId", lang) DO UPDATE SET title = EXCLUDED.title, content = EXCLUDED.content,
					excerpt = NULL, "updatedAt" = EXCLUDED."updatedAt"`;
			Object.assign(details, { lang });
			event = article.isPublished ? 'NEWS_PUBLISHED_TRANSLATION_EDITED' : 'NEWS_TRANSLATION_SAVED';
			break;
		}
		case 'category':
			if (article.isPublished || article.category === command.category) return null;
			await tx.$executeRaw`UPDATE "OfficialNews" SET category = ${command.category} WHERE "newsId" = ${id}`;
			Object.assign(details, { category: command.category });
			event = 'NEWS_CATEGORY_CHANGED';
			break;
		case 'thumbnail': {
			if (article.isPublished || article.thumbnail === command.thumbnail) return null;
			const approved = command.thumbnail ? await readOfficialNewsThumbnail(command.thumbnail) : null;
			await tx.$executeRaw`UPDATE news SET image = ${approved?.image ?? null}, "imageMimeType" = ${approved?.mime ?? null},
				"updatedAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ${id}`;
			Object.assign(details, { previousThumbnail: article.thumbnail, thumbnail: command.thumbnail });
			event = 'NEWS_THUMBNAIL_CHANGED';
			break;
		}
		case 'poll': {
			const endAt = new Date(command.endAt);
			if (article.isPublished || endAt <= now) return null;
			const previous = await tx.poll.findUnique({ where: { newsId: id }, select: { id: true } });
			if (previous) {
				const [votes] = await tx.$queryRaw<{ present: boolean }[]>`SELECT EXISTS (
					SELECT "pollId" FROM poll_votes WHERE "pollId" = ${previous.id}) AS present`;
				if (votes.present) return null;
				await tx.poll.delete({ where: { id: previous.id } });
			}
			await tx.poll.create({
				data: {
					newsId: id,
					endAt,
					options: {
						create: command.options.map((labels, sortOrder) => ({
							sortOrder,
							translations: {
								create: Object.entries(labels).map(([lang, label]) => ({
									lang: lang as keyof typeof labels,
									label
								}))
							}
						}))
					}
				}
			});
			event = 'NEWS_POLL_SAVED';
			break;
		}
	}
	await tx.$executeRaw`UPDATE "OfficialNews" SET revision = revision + 1 WHERE "newsId" = ${id}`;
	await audit(tx, actor, event, String(id), details);
	return { id, revision: article.revision + 1 };
}
