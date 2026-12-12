import sharp from 'sharp';

import { Prisma } from '../../../../prisma/index.js';

export const newsImageByteLimit = 1_000_000;
export const uploadedNewsImageJoin = Prisma.sql`
	LEFT JOIN public.game_news_image uploaded ON uploaded."newsId" = n.id
`;

export async function normalizeNewsImage(input: Buffer) {
	const png = input.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
	const jpeg = input.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
	const webp = input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP';
	if ((!png && !jpeg && !webp) || input.length > newsImageByteLimit) return null;

	try {
		const image = sharp(input, { limitInputPixels: 16_000_000, failOn: 'error' });
		const metadata = await image.metadata();
		if (
			!metadata.width ||
			!metadata.height ||
			metadata.width * metadata.height > 16_000_000 ||
			(metadata.pages ?? 1) > 1
		) {
			return null;
		}
		const output = await image
			.rotate()
			.resize({ width: 240, height: 240, fit: 'inside', withoutEnlargement: true })
			.webp({ quality: 80 })
			.toBuffer();
		return output.length <= newsImageByteLimit ? output : null;
	} catch {
		return null;
	}
}
