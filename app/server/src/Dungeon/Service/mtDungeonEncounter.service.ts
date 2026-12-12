/** A read-only, authenticated pending encounter. No fights or rewards here. */
import { normalizeMtDungeonLanguage } from '@dinorpg/core/models/dungeon/dungeon.catalog.js';
import { describeMtDungeonPendingEncounter } from '@dinorpg/core/models/dungeon/dungeon.encounter.js';
import { mtScenarioFightIntent } from '@dinorpg/core/models/dungeon/dungeon.fight.js';

import { isMtDungeonSuspended } from '../mtDungeonSuspension.js';
import { MtDungeonFightError, resolveScenarioRoster } from './mtDungeonFight.service.js';
import { projectMtDungeonMessageIcon } from './mtDungeonPublicProjection.js';
import { getMtDungeonArchive, mtDungeonDependencies } from './mtDungeonRuntime.service.js';
import { MtDungeonSessionError, type MtSessionIdentity } from './mtDungeonSession.service.js';

export async function getMtDungeonPendingEncounter(identity: MtSessionIdentity, language: unknown) {
	const repository = mtDungeonDependencies().repository;
	const session = await repository.load(identity);
	if (!session) throw new MtDungeonSessionError('not-found');
	const suspended = isMtDungeonSuspended(session.mapId);
	const archive = getMtDungeonArchive();
	const config = archive.configuration(session.mapId);
	const dungeonId = session.mapId.slice(0, session.mapId.lastIndexOf('_'));
	const original = archive.definition(dungeonId);
	const localized = archive.localizedDefinition(dungeonId, normalizeMtDungeonLanguage(language));
	const encounter = describeMtDungeonPendingEncounter({
		configuration: config,
		session,
		definition: original,
		localized: localized.definition,
		languageUsed: localized.languageUsed
	});
	if (!encounter) return { suspended, encounter: null };
	const { kind, mapId, revision, status } = encounter;
	const base = { kind, mapId, revision, status };
	if (kind !== 'scenario' && kind !== 'scenario-combat') return { suspended, encounter: base };
	const stage = Number(mapId.slice(mapId.lastIndexOf('_') + 1));
	const messageIcon = projectMtDungeonMessageIcon(original.stages[stage]?.scenarios[session.pending!.itemValue!]);
	let supported = false;
	if (kind === 'scenario-combat' && !suspended) {
		try {
			resolveScenarioRoster(mtScenarioFightIntent(session, encounter));
			supported = true;
		} catch (error) {
			if (!(error instanceof MtDungeonFightError) || error.code !== 'unknown-monster') throw error;
		}
	}
	return {
		suspended,
		encounter: {
			...base,
			status: suspended
				? 'suspended'
				: kind === 'scenario-combat'
					? supported
						? 'ready-for-combat'
						: 'original-monster-unavailable'
					: status,
			text: encounter.text,
			messageIcon,
			languageUsed: encounter.languageUsed
		}
	};
}
