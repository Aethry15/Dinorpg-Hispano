import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { Prisma } from '../../../../prisma/client.js';

// Official news only carry images from this list, checked byte for byte: staff pick one, never upload.
export const founderGemThumbnail = 'founder-gem';
export const clanChampionshipThumbnail = 'clan-championship';

const approvedThumbnails = {
	[founderGemThumbnail]: {
		file: '../../../../client/src/assets/epicRewards/collec_founder_gem.webp',
		sha256: 'c620cc369825c36c5607e04071bb38d48362782a3d9fe5b7b0a1e7dd93beffdd',
		bytes: 63_488
	},
	[clanChampionshipThumbnail]: {
		file: '../../../../client/src/assets/news/clan_championship.webp',
		sha256: '7935d3191d6e9bd1110b6f70ff5de7a701d487b5de5d3ab1baa4546567e76a97',
		bytes: 54_880
	}
} as const;

export const officialNewsThumbnails = [founderGemThumbnail, clanChampionshipThumbnail] as const;
export type OfficialNewsThumbnail = (typeof officialNewsThumbnails)[number];

const thumbnailMime = 'image/webp';

// Both editorial queries alias the news table as n. Bytes stay out of public responses.
export const officialNewsThumbnail = Prisma.sql`CASE
	WHEN n."imageMimeType" = ${thumbnailMime} THEN CASE ${Prisma.join(
		officialNewsThumbnails.map(
			kind => Prisma.sql`WHEN octet_length(n.image) = ${approvedThumbnails[kind].bytes}
				AND encode(sha256(n.image), 'hex') = ${approvedThumbnails[kind].sha256} THEN ${kind}::text`
		),
		' '
	)} END
	END`;

export async function readOfficialNewsThumbnail(kind: OfficialNewsThumbnail) {
	const approved = approvedThumbnails[kind];
	const image = await readFile(new URL(approved.file, import.meta.url));
	if (image.length !== approved.bytes || createHash('sha256').update(image).digest('hex') !== approved.sha256) {
		throw new Error('Official news thumbnail failed integrity verification');
	}
	return { image, mime: thumbnailMime };
}
