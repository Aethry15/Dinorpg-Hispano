import { AsyncLocalStorage } from 'node:async_hooks';

import { Prisma } from '../../../../prisma/client.js';
import { prisma } from '../../prisma.js';
import { editorialLanguage } from '../Schema/officialNews.schema.js';
import { eventAnnouncements, officialEventNamespace, type EventAnnouncement, type OfficialEventSources } from './officialEventNews.catalog.js';

const occurrencePattern = (source: OfficialEventSources[number]) =>
	source === 'dojo-tournament' || source === 'monster-hunt'
		? '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
		: '[0-9]{4}';
const context = new AsyncLocalStorage<ReadonlySet<OfficialEventSources[number]>>();

export function withOfficialEventNews<T>(sources: OfficialEventSources, run: () => T): T {
	return context.run(new Set(sources), run);
}

export function officialEventNewsFilter(sources: OfficialEventSources) {
	const matches = Object.entries(eventAnnouncements)
		.filter(([, announcement]) => sources.includes(announcement.source))
		.map(([kind, announcement]) => Prisma.sql`(n.slug ~ ${`^${officialEventNamespace}${kind}-${occurrencePattern(announcement.source)}$`} AND n.type = ${announcement.type}::"NewsType")`);
	return matches.length ? Prisma.sql`(${Prisma.join(matches, ' OR ')})` : Prisma.sql`FALSE`;
}

// Outside an official job the caller keeps its existing beta/legacy publisher.
export async function publishOfficialEventNews(
	kind: EventAnnouncement,
	occurrence: number | string,
	publishedAt: Date,
	client = prisma
): Promise<boolean | undefined> {
	const allowed = context.getStore();
	if (!allowed) return undefined;
	const announcement = eventAnnouncements[kind];
	if (!allowed.has(announcement.source)) return false;
	const key = String(occurrence);
	if (!new RegExp(`^${occurrencePattern(announcement.source)}$`, 'u').test(key)) {
		throw new Error('Invalid automatic news occurrence');
	}

	return client.$transaction(async tx => {
		const [article] = await tx.$queryRaw<{ id: number }[]>`
			INSERT INTO news (slug, type, "isPublished", "publishedAt", "updatedAt")
			VALUES (${`${officialEventNamespace}${kind}-${key}`}, ${announcement.type}::"NewsType", TRUE, ${publishedAt}, CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
			ON CONFLICT (slug) DO NOTHING RETURNING id`;
		if (!article) return false;
		await tx.newsTranslation.createMany({
			data: editorialLanguage.options.map(lang => {
				const [title, content] = announcement.copy[lang];
				return { newsId: article.id, lang, title, content };
			})
		});
		return true;
	});
}
