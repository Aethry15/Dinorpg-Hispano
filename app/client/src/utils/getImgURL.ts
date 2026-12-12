import pmiMissionBook from '../assets/icons/pmi_mission_book.svg';

const images = import.meta.glob(
	[
		'../assets/**/*.{webp,png,gif,jpg,jpeg,svg}',
		'!../assets/achievements/pmi.webp',
		'!../assets/epicRewards/collec_pmi.webp'
	],
	{ eager: true, query: '?url', import: 'default' }
) as Record<string, string>;

export function getImgURL(path: string, imgName: string, pixel?: boolean, animated?: boolean): string {
	if ((path === 'achievements' && imgName === 'pmi') || (path === 'epicRewards' && imgName === 'collec_pmi')) {
		return pmiMissionBook;
	}

	const ext = animated ? 'gif' : pixel ? 'png' : 'webp';
	const key = `../assets/${path}/${imgName}.${ext}`.replace(/\/+/g, '/');

	const image =
		images[key] ?? images[`../assets/${path}/${imgName}.png`] ?? images[`../assets/${path}/${imgName}.webp`];

	if (!image) {
		console.warn(`[getImgURL] Missing image: ${key}`);
		return '';
	}

	return image;
}
