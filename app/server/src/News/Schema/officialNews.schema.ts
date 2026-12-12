import { z } from 'zod';

import { officialEventNamespace } from '../Service/officialEventNews.catalog.js';
import { officialNewsThumbnails } from '../Service/officialNewsThumbnail.js';

export const editorialLanguage = z.enum(['ES', 'EN', 'FR', 'DE']);
const category = z.enum(['announcement', 'update', 'maintenance', 'event', 'compensation', 'notice']);
const cleanText = (max: number, multiline = false) =>
	z
		.string()
		.transform(value => value.normalize('NFC').replace(/\r\n?/gu, '\n').trim())
		.pipe(
			z
				.string()
				.min(1)
				.max(max)
				.refine(value => {
					const plain = multiline ? value.replace(/\n/gu, '') : value;
					return !/[<>\p{Cc}\p{Cf}]/u.test(plain);
				}, 'Use plain text without markup or control characters')
		);
const id = z.number().int().positive().max(2_147_483_647);
const change = { id, revision: z.number().int().nonnegative().max(2_147_483_647) };

export const editorialCommand = z.discriminatedUnion('action', [
	z.strictObject({
		action: z.literal('create'),
		slug: z
			.string()
			.max(120)
			.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
			.refine(slug => !slug.startsWith(officialEventNamespace), 'Reserved for automatic announcements'),
		category
	}),
	z.strictObject({ action: z.literal('preview'), id, lang: editorialLanguage }),
	z.strictObject({ action: z.literal('list') }),
	z.strictObject({
		action: z.literal('translation'),
		...change,
		lang: editorialLanguage,
		title: cleanText(255),
		content: cleanText(20_000, true)
	}),
	z.strictObject({ action: z.literal('category'), ...change, category }),
	z.strictObject({ action: z.literal('thumbnail'), ...change, thumbnail: z.enum(officialNewsThumbnails).nullable() }),
	z.strictObject({ action: z.literal('publish'), ...change, at: z.iso.datetime().optional() }),
	z.strictObject({ action: z.literal('withdraw'), ...change }),
	z.strictObject({
		action: z.literal('poll'),
		...change,
		endAt: z.iso.datetime(),
		options: z
			.array(z.partialRecord(editorialLanguage, cleanText(255)).refine(option => Object.keys(option).length > 0))
			.min(2)
			.max(12)
	}),
	z.strictObject({ action: z.literal('close-poll'), ...change }),
	z.strictObject({ action: z.literal('editor'), staffId: z.uuid(), enabled: z.boolean() })
]);
export type EditorialCommand = z.infer<typeof editorialCommand>;
export type EditorialLanguage = z.infer<typeof editorialLanguage>;
