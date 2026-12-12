import anton from '../assets/fonts/Anton-Regular.ttf';
import dejavuBold from '../assets/fonts/DejaVuSans-Bold.ttf';
import dejavu from '../assets/fonts/DejaVuSans.ttf';
import liberation from '../assets/fonts/LiberationSans-Bold.ttf';

const fonts = [
	{ family: 'drpg-arial', weight: 'bold', url: liberation },
	{ family: 'drpg-impact', weight: 'bold', url: anton },
	{ family: 'drpg-verdana', weight: 'normal', url: dejavu },
	{ family: 'drpg-verdana', weight: 'bold', url: dejavuBold }
];

let ready: Promise<void> | undefined;

export function ensureAnimationFonts(): Promise<void> {
	return (ready ??= Promise.allSettled(fonts.map(async ({ family, weight, url }) => {
		document.fonts.add(await new FontFace(family, `url("${url}")`, { weight }).load());
	})).then(results => {
		if (results.some(result => result.status === 'rejected')) {
			console.warn('[fight] A font could not be loaded. The browser fallback will be used.');
		}
	}));
}
