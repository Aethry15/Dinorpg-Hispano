import type { NewsType } from '@dinorpg/core/models/news/news.js';

import { prisma } from '../../prisma.js';
import type { EditorialLanguage } from '../Schema/officialNews.schema.js';
import { clanChampionshipNewsFilter } from './clanChampionshipNews.service.js';
import type { OfficialEventSources } from './officialEventNews.catalog.js';
import { officialEventNewsFilter } from './officialEventNews.service.js';
import { uploadedNewsImageJoin } from './officialNewsImage.service.js';
import { type OfficialNewsThumbnail, officialNewsThumbnail } from './officialNewsThumbnail.js';

type Published = {
	id: number;
	type: NewsType;
	createdAt: Date;
	category: string;
	title: string;
	content: string;
	publishedAt: Date;
	likes: number;
	likedByMe: boolean;
	thumbnail: OfficialNewsThumbnail | null;
	imageVersion: string | null;
};
const GUEST_VOTER = '00000000-0000-0000-0000-000000000000';

export function listOfficialNews(
	page: number,
	lang: EditorialLanguage,
	sources: OfficialEventSources,
	userId?: string
) {
	return prisma.$transaction(
		async tx => {
			const articles = await tx.$queryRaw<Published[]>`
			SELECT n.id, n.type, n."createdAt", COALESCE(o.category, 'event') AS category, t.title, t.content, n."publishedAt",
				CASE WHEN o."newsId" IS NOT NULL OR ${clanChampionshipNewsFilter} THEN (${officialNewsThumbnail}) END AS thumbnail,
				encode(uploaded.digest, 'hex') AS "imageVersion",
				(SELECT count(*)::int FROM news_likes l WHERE l."newsId" = n.id) AS likes,
				EXISTS (SELECT 1 FROM news_likes l WHERE l."newsId" = n.id AND l."userId" = ${userId ?? null}::uuid) AS "likedByMe"
			FROM news n LEFT JOIN "OfficialNews" o ON n.id = o."newsId"
			${uploadedNewsImageJoin}
			JOIN news_translations t ON t."newsId" = n.id AND t.lang = ${lang}::"Language"
			WHERE n."isPublished" AND n."publishedAt" <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
			AND (o."newsId" IS NOT NULL OR ${officialEventNewsFilter(sources)} OR ${clanChampionshipNewsFilter})
			-- Place the December announcement immediately above update #4 only when both are visible.
			-- This runs before pagination and leaves publication timestamps unchanged.
			ORDER BY CASE WHEN n.slug = 'campeonato-de-clanes-2026-12' THEN
				GREATEST(n."publishedAt", MAX(n."publishedAt") FILTER (WHERE n.id = 4 AND o.category = 'update') OVER ())
				ELSE n."publishedAt" END DESC,
				(n.slug = 'campeonato-de-clanes-2026-12') DESC, n.id DESC
			LIMIT 10 OFFSET ${(page - 1) * 10}`;
			if (!articles.length) return [];
			const polls = await tx.poll.findMany({
				where: { newsId: { in: articles.map(article => article.id) } },
				select: {
					id: true,
					newsId: true,
					endAt: true,
					isActive: true,
					votes: { where: { userId: userId ?? GUEST_VOTER }, select: { pollOptionId: true } },
					options: {
						orderBy: { sortOrder: 'asc' },
						select: {
							id: true,
							translations: { where: { lang }, select: { label: true } },
							_count: { select: { votes: true } }
						}
					}
				}
			});
			const byArticle = new Map(
				polls
					.filter(poll => poll.options.length >= 2 && poll.options.every(option => option.translations.length))
					.map(poll => [
						poll.newsId,
						{
							id: poll.id,
							endAt: poll.endAt,
							isActive: poll.isActive && poll.endAt > new Date(),
							myVoteOptionId: poll.votes[0]?.pollOptionId ?? null,
							options: poll.options.map(option => ({
								id: option.id,
								label: option.translations[0].label,
								votes: option._count.votes
							}))
						}
					])
			);
			return articles.map(article => ({
				...article,
				poll: byArticle.get(article.id) ?? null
			}));
		},
		{ isolationLevel: 'RepeatableRead' }
	);
}

export async function getPublicNewsImage(id: number, sources: OfficialEventSources) {
	const [article] = await prisma.$queryRaw<{ image: Uint8Array }[]>`
		SELECT uploaded.image FROM public.news n LEFT JOIN public."OfficialNews" o ON o."newsId" = n.id
		${uploadedNewsImageJoin}
		WHERE n.id = ${id} AND n."isPublished" AND n."publishedAt" <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
		AND uploaded.digest IS NOT NULL
		AND (o."newsId" IS NOT NULL OR ${officialEventNewsFilter(sources)} OR ${clanChampionshipNewsFilter})
	`;
	return article?.image;
}

export function setOfficialNewsLike(newsId: number, userId: string, liked: boolean, sources: OfficialEventSources) {
	return prisma.$transaction(async tx => {
		const [article] = await tx.$queryRaw<{ id: number }[]>`
			SELECT n.id FROM news n LEFT JOIN "OfficialNews" o ON n.id = o."newsId"
			WHERE n.id = ${newsId} AND n."isPublished" AND n."publishedAt" <= clock_timestamp() AT TIME ZONE 'UTC'
			AND (o."newsId" IS NOT NULL OR ${officialEventNewsFilter(sources)})
			FOR SHARE OF n`;
		if (!article) return null;

		const reaction = { newsId, userId };
		if (liked) {
			await tx.newsLike.createMany({ data: reaction, skipDuplicates: true });
		} else {
			await tx.newsLike.deleteMany({ where: reaction });
		}
		return { newsId, likes: await tx.newsLike.count({ where: { newsId } }), likedByMe: liked };
	});
}

export function voteOfficialNews(
	pollId: number,
	optionId: number,
	userId: string,
	lang: EditorialLanguage,
	sources: OfficialEventSources = []
) {
	return prisma.$transaction(async tx => {
		const [article] = await tx.$queryRaw<{ id: number }[]>`
			SELECT n.id FROM polls p JOIN news n ON n.id = p."newsId" LEFT JOIN "OfficialNews" o ON o."newsId" = n.id
			WHERE p.id = ${pollId} AND n."isPublished" AND n."publishedAt" <= clock_timestamp() AT TIME ZONE 'UTC'
			AND (o."newsId" IS NOT NULL OR ${officialEventNewsFilter(sources)} OR ${clanChampionshipNewsFilter})
			AND EXISTS (SELECT 1 FROM news_translations t WHERE t."newsId" = n.id AND t.lang = ${lang}::"Language")
			FOR UPDATE OF n`;
		if (!article) return false;
		const [poll] = await tx.$queryRaw<{ eligible: boolean }[]>`SELECT EXISTS (
			SELECT 1 FROM polls p JOIN poll_options option ON option."pollId" = p.id
			WHERE p.id = ${pollId} AND option.id = ${optionId} AND p."isActive" AND p."endAt" > clock_timestamp() AT TIME ZONE 'UTC'
			AND NOT EXISTS (SELECT 1 FROM poll_options o WHERE o."pollId" = p.id AND NOT EXISTS (
				SELECT 1 FROM poll_option_translations t WHERE t."pollOptionId" = o.id AND t.lang = ${lang}::"Language"
			))) AS eligible`;
		if (!poll.eligible) return false;
		await tx.pollVote.upsert({
			where: { unique_user_vote_per_poll: { pollId, userId } },
			create: { pollId, pollOptionId: optionId, userId },
			update: { pollOptionId: optionId, votedAt: new Date() }
		});
		return true;
	});
}
