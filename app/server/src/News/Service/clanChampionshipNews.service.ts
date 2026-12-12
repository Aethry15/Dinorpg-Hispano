import { nextClanChampionshipWindow } from '@dinorpg/core/models/clan/clanChampionship.js';

import { Prisma } from '../../../../prisma/client.js';
import { editorialLanguage, type EditorialLanguage } from '../Schema/officialNews.schema.js';
import { officialEventNamespace } from './officialEventNews.catalog.js';
import { clanChampionshipThumbnail, readOfficialNewsThumbnail } from './officialNewsThumbnail.js';

type Tx = Prisma.TransactionClient;

/**
 * The news published when a Clan Championship ends: champion, runner-up and semifinalists. They live in
 * the automatic news namespace and always show in the official news, whatever the automatic
 * sources the server enables.
 */
const slugPrefix = `${officialEventNamespace}clan-championship-end-`;
export const clanChampionshipNewsFilter = Prisma.sql`(n.slug ~ ${`^${slugPrefix}[0-9]+$`} AND n.type = 'championship'::"NewsType")`;

const locales: Record<EditorialLanguage, string> = { ES: 'es-PE', EN: 'en-GB', FR: 'fr-FR', DE: 'de-DE' };

interface Podium {
	champion: string;
	runnerUp: string | null;
	semifinalists: string[];
	next: Date;
}

function copy(lang: EditorialLanguage, { champion, runnerUp, semifinalists, next }: Podium): [string, string] {
	const date = next.toLocaleDateString(locales[lang], { day: 'numeric', month: 'long', timeZone: 'UTC' });
	const and = { ES: ' y ', EN: ' and ', FR: ' et ', DE: ' und ' }[lang];
	const semis =
		semifinalists.length > 1
			? `${semifinalists.slice(0, -1).join(', ')}${and}${semifinalists.at(-1)}`
			: semifinalists[0];
	const lines = {
		ES: {
			title: `¡${champion} gana el Campeonato de Clanes!`,
			intro: `Terminó el Campeonato de Clanes. ¡Enhorabuena a ${champion} y a todos los clanes que lucharon!`,
			heading: 'Clasificación final',
			champion: `Campeón: ${champion}`,
			runnerUp: `Finalista: ${runnerUp}`,
			semis: `Semifinalistas: ${semis}`,
			outro: `Los premios ya están en el inventario de cada jugador. La próxima edición abre sus inscripciones el ${date}.`
		},
		EN: {
			title: `${champion} wins the Clan Championship!`,
			intro: `The Clan Championship is over. Congratulations to ${champion} and to every clan that fought!`,
			heading: 'Final standings',
			champion: `Champion: ${champion}`,
			runnerUp: `Runner-up: ${runnerUp}`,
			semis: `Semifinalists: ${semis}`,
			outro: `The prizes are already in every player's inventory. The next edition opens registration on ${date}.`
		},
		FR: {
			title: `${champion} remporte le Championnat des Clans !`,
			intro: `Le Championnat des Clans est terminé. Bravo à ${champion} et à tous les clans qui ont combattu !`,
			heading: 'Classement final',
			champion: `Champion : ${champion}`,
			runnerUp: `Finaliste : ${runnerUp}`,
			semis: `Demi-finalistes : ${semis}`,
			outro: `Les récompenses sont déjà dans l’inventaire de chaque joueur. La prochaine édition ouvre ses inscriptions le ${date}.`
		},
		DE: {
			title: `${champion} gewinnt die Clan-Meisterschaft!`,
			intro: `Die Clan-Meisterschaft ist vorbei. Glückwunsch an ${champion} und an alle Clans, die gekämpft haben!`,
			heading: 'Endstand',
			champion: `Meister: ${champion}`,
			runnerUp: `Finalist: ${runnerUp}`,
			semis: `Halbfinalisten: ${semis}`,
			outro: `Die Preise sind bereits im Inventar jedes Spielers. Die nächste Ausgabe öffnet die Anmeldung am ${date}.`
		}
	}[lang];
	const list = [lines.champion, ...(runnerUp ? [lines.runnerUp] : []), ...(semis ? [lines.semis] : [])];
	return [
		lines.title,
		[lines.intro, '', `## ${lines.heading}`, ...list.map(line => `- ${line}`), '', lines.outro].join('\n')
	];
}

/** Publishes the closing news of a championship, once: a second call for the same one does nothing. */
export async function publishClanChampionshipNews(
	tx: Tx,
	championshipId: number,
	podium: { champion: number | null; runnerUp: number | null; semifinalists: number[] },
	publishedAt: Date
) {
	if (podium.champion === null) return false;
	const ids = [podium.champion, podium.runnerUp, ...podium.semifinalists].filter((id): id is number => id !== null);
	const clans = await tx.clan.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
	const name = (id: number | null) => (id === null ? null : (clans.find(clan => clan.id === id)?.name ?? null));
	const champion = name(podium.champion);
	if (!champion) return false;
	const details: Podium = {
		champion,
		runnerUp: name(podium.runnerUp),
		semifinalists: podium.semifinalists.map(name).filter((clan): clan is string => !!clan),
		next: nextClanChampionshipWindow(new Date(publishedAt.getTime() + 1000)).registrationAt
	};
	const picture = await readOfficialNewsThumbnail(clanChampionshipThumbnail);
	const [article] = await tx.$queryRaw<{ id: number }[]>`
		INSERT INTO news (slug, type, image, "imageMimeType", "isPublished", "publishedAt", "updatedAt")
		VALUES (${`${slugPrefix}${championshipId}`}, 'championship'::"NewsType", ${picture.image}, ${picture.mime}, TRUE,
			${publishedAt}, CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
		ON CONFLICT (slug) DO NOTHING RETURNING id`;
	if (!article) return false;
	await tx.newsTranslation.createMany({
		data: editorialLanguage.options.map(lang => {
			const [title, content] = copy(lang, details);
			return { newsId: article.id, lang, title, content };
		})
	});
	return true;
}
