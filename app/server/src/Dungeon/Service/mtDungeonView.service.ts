/**
 * Authenticated, viewport-limited MT test renderer.
 * The original Flash perlinNoise pixels have not been recovered; this endpoint
 * now uses explicitly approximate EternalTwin-style value noise (not Flash perlinNoise).
 * Never return the complete DungeonStructure or hidden event coordinates.
 */
import {
	effectiveMtDungeonScenarioIcons,
	isMtDungeonBlockUnlocked
} from '@dinorpg/core/models/dungeon/dungeon.blocks.js';
import { createMtDungeonFog, revealMtDungeonFog } from '@dinorpg/core/models/dungeon/dungeon.exploration.js';
import { buildMtDungeonScene, isMtFogRevealed } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import { getDungeonSkin } from '@dinorpg/core/models/dungeon/dungeon.skins.js';
import { createMtDungeonTerrainNoise } from '@dinorpg/core/models/dungeon/dungeon.terrainNoise.js';
import { redactMtDungeonViewport } from '@dinorpg/core/models/dungeon/dungeon.viewport.js';

import { isMtDungeonSuspended } from '../mtDungeonSuspension.js';
import { getVisibleMtDungeonGuardianVisuals } from './mtDungeonGuardianVisuals.service.js';
import { projectMtDungeonScene } from './mtDungeonPublicProjection.js';
import { getMtDungeonArchive, mtDungeonDependencies } from './mtDungeonRuntime.service.js';
import { MtDungeonSessionError, type MtSessionIdentity } from './mtDungeonSession.service.js';

type Session = NonNullable<Awaited<ReturnType<ReturnType<typeof mtDungeonDependencies>['repository']['load']>>>;
type Configuration = ReturnType<ReturnType<typeof getMtDungeonArchive>['configuration']>;

function visibleFog(session: Session, map: Configuration['map']): Uint8Array {
	// Older runs can lack a fog snapshot. Reveal only what the current position authorizes.
	return session.fog === null
		? revealMtDungeonFog(map, createMtDungeonFog(map), session.position)
		: Uint8Array.from(session.fog);
}

export function getVisibleMtDungeonBlocks(session: Session, cfg: Configuration) {
	const fog = visibleFog(session, cfg.map);
	const blockIndexes = new Set((cfg.blockRules ?? []).map(rule => rule.scenarioIndex));
	return cfg.map.levels.flatMap((floor, level) =>
		floor.rooms.flatMap(({ item }) =>
			item?.kind === 'IScenario' && blockIndexes.has(item.value) && isMtFogRevealed(fog, cfg.map, level, item.x, item.y)
				? [
						{
							x: item.x,
							y: item.y,
							l: level,
							unlocked: isMtDungeonBlockUnlocked(cfg.blockRules, item.value, session.flags)
						}
					]
				: []
		)
	);
}

export async function getMtDungeonCurrentView(identity: MtSessionIdentity) {
	const session = await mtDungeonDependencies().repository.load(identity);
	if (!session) throw new MtDungeonSessionError('not-found');
	const archive = getMtDungeonArchive();
	const cfg = archive.configuration(session.mapId);
	const dungeonId = session.mapId.slice(0, session.mapId.lastIndexOf('_'));
	const stage = Number(session.mapId.slice(session.mapId.lastIndexOf('_') + 1));
	const definition = archive.definition(dungeonId);
	const skinName = definition.stages[stage]?.skin;
	const skin = skinName && getDungeonSkin(skinName);
	if (!skin) throw new Error(`Original MT skin missing for ${session.mapId}`);
	const { position, flags } = session;
	const fog = visibleFog(session, cfg.map);
	const scene = buildMtDungeonScene({
		map: cfg.map,
		level: position.l,
		viewX: position.x - 4,
		viewY: position.y - 4,
		skin,
		// Neutral fallback until original Flash perlinNoise implementation is ported.
		noiseAt: createMtDungeonTerrainNoise(session.mapId, position.l, skin.perlin),
		flags: new Set(flags),
		scenarioIcons: effectiveMtDungeonScenarioIcons(cfg.scenarioIcons, cfg.blockRules, flags),
		tower: cfg.tower,
		fog
	});
	// Never expose monsters on tiles that have not been revealed.
	const visibleScene = redactMtDungeonViewport(scene, cfg.map, [...fog]);
	const guardianSprites = getVisibleMtDungeonGuardianVisuals(
		visibleScene,
		cfg.map.width,
		cfg.map.height,
		definition.monsters
	);
	return {
		mapId: session.mapId,
		revision: session.revision,
		suspended: isMtDungeonSuspended(session.mapId),
		position: { ...position },
		tower: definition.tower,
		scene: projectMtDungeonScene(visibleScene),
		guardianSprites,
		...(process.env.NODE_ENV === 'development'
			? { limitations: ['approximate-terrain-noise', 'flash-actor-not-yet-ported'] as const }
			: {})
	};
}
