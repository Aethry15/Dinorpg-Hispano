import type { MtDungeonScenarioDefinition } from '@dinorpg/core/models/dungeon/dungeon.definition.js';
import type { MtDungeonScene } from '@dinorpg/core/models/dungeon/dungeon.scene.js';
import type { MtDungeonSession } from '@dinorpg/core/models/dungeon/dungeon.session.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';

import { isMtDungeonSuspended } from '../mtDungeonSuspension.js';

type BoundaryAction = 'surface-exit' | 'forward' | 'backward';

export function projectMtDungeonSession(session: MtDungeonSession, stageCount: number) {
	const { mapId, position, revision, locked, pending } = session;
	const stage = Number(mapId.slice(mapId.lastIndexOf('_') + 1));
	const suspended = isMtDungeonSuspended(mapId);
	let boundaryAction: BoundaryAction | null = null;
	if (!suspended && Number.isInteger(stage) && stage >= 0 && stage < stageCount) {
		if (pending?.kind === 'boundary-start') boundaryAction = stage === 0 ? 'surface-exit' : 'backward';
		if (pending?.kind === 'boundary-exit') boundaryAction = stage === stageCount - 1 ? 'surface-exit' : 'forward';
	}
	return {
		mapId,
		position: { x: position.x, y: position.y, l: position.l },
		revision,
		locked,
		suspended,
		keyIds: session.keys.flatMap((owned, id) => (owned ? [id] : [])),
		pending: pending ? { kind: pending.kind } : null,
		boundaryAction
	};
}

/** Guardian appearance comes from the resolved sprite list, without selector inputs. */
export function projectMtDungeonScene(scene: MtDungeonScene) {
	return {
		viewport: scene.viewport,
		level: scene.level,
		mapWidth: scene.mapWidth,
		mapHeight: scene.mapHeight,
		skinKey: scene.skinKey,
		fogMask: scene.fogMask,
		fogColor: scene.fogColor,
		floor: scene.floor,
		overlays: scene.overlays,
		walls: scene.walls,
		features: scene.features.filter(feature => feature.kind !== 'guardian'),
		fog: scene.fog
	};
}

const RENDERED_MESSAGE_ICONS = new Set(['chest', 'scroll', 'skel', 'gold', 'key']);

/** Preserve the original map icon when its Flash message icon has no exported frame. */
export function projectMtDungeonMessageIcon(
	scenario: Pick<MtDungeonScenarioDefinition, 'icon' | 'messageIcon'> | undefined
): string | null {
	if (scenario?.messageIcon && RENDERED_MESSAGE_ICONS.has(scenario.messageIcon)) return scenario.messageIcon;
	return scenario?.icon && RENDERED_MESSAGE_ICONS.has(scenario.icon) ? scenario.icon : null;
}

const PUBLIC_FIGHT_FIELDS = [
	'fighters',
	'goldEarned',
	'xpEarned',
	'levelUp',
	'totalHpLost',
	'result',
	'outcome',
	'history',
	'hpLost',
	'itemsUsed',
	'place',
	'startText',
	'endText',
	'itemWon',
	'itemWonQuantity',
	'monsterHuntLoot',
	'monsterHuntRewards',
	'statusReward',
	'dialogReturn',
	'source',
	'background',
	'trainingProgram',
	'missionCompletion',
	'scenario',
	'autoReequipped',
	'missingReequip',
	'monsterKillCount',
	'movementEvent',
	'bothStand'
] as const satisfies readonly (keyof FightResult)[];

/** A confirmed result is replayable, but a stored object is not an HTTP response schema. */
export function projectMtDungeonFightResult(result: FightResult): FightResult {
	const visible = Object.fromEntries(PUBLIC_FIGHT_FIELDS.map(field => [field, result[field]])) as Omit<
		FightResult,
		'dungeonReturn'
	>;
	const context = result.dungeonReturn;
	return {
		...visible,
		...(context ? { dungeonReturn: { leaderDinozId: context.leaderDinozId, mapId: context.mapId } } : {})
	};
}
