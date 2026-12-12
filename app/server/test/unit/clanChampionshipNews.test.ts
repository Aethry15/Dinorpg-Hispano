import { describe, expect, it } from 'vitest';

import { publishClanChampionshipNews } from '../../src/News/Service/clanChampionshipNews.service.js';

function fakeTx(inserted = true) {
	const translations: { lang: string; title: string; content: string }[] = [];
	const tx = {
		clan: {
			findMany: async () => [
				{ id: 1, name: 'Los Raptores' },
				{ id: 2, name: 'Garra Roja' },
				{ id: 3, name: 'Tormenta' },
				{ id: 4, name: 'Bosque Eterno' }
			]
		},
		$queryRaw: async () => (inserted ? [{ id: 77 }] : []),
		newsTranslation: { createMany: async ({ data }: { data: typeof translations }) => translations.push(...data) }
	};
	return { tx: tx as never, translations };
}

describe('closing news of the Clan Championship', () => {
	it('names the champion, the runner-up and the semifinalists in every language', async () => {
		const { tx, translations } = fakeTx();
		const published = await publishClanChampionshipNews(
			tx,
			5,
			{ champion: 1, runnerUp: 2, semifinalists: [3, 4] },
			new Date('2026-12-28T15:00:00Z')
		);
		expect(published).toBe(true);
		expect(translations.map(t => t.lang).sort()).toEqual(['DE', 'EN', 'ES', 'FR']);
		const es = translations.find(t => t.lang === 'ES')!;
		expect(es.title).toBe('¡Los Raptores gana el Campeonato de Clanes!');
		expect(es.content).toContain('- Campeón: Los Raptores');
		expect(es.content).toContain('- Finalista: Garra Roja');
		expect(es.content).toContain('- Semifinalistas: Tormenta y Bosque Eterno');
		expect(es.content).toContain('12 de febrero');
	});

	it('does nothing twice for the same championship, nor without a champion', async () => {
		const again = fakeTx(false);
		expect(await publishClanChampionshipNews(again.tx, 5, { champion: 1, runnerUp: 2, semifinalists: [] }, new Date())).toBe(false);
		expect(again.translations).toHaveLength(0);
		const none = fakeTx();
		expect(await publishClanChampionshipNews(none.tx, 5, { champion: null, runnerUp: null, semifinalists: [] }, new Date())).toBe(false);
	});
});
