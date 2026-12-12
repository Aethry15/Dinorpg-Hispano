import { expect, it } from 'vitest';

import { mtDungeonBoundaryAction } from '../../../src/components/dungeon/mtDungeonBoundaryAction.js';

it.each(['forward', 'backward', 'surface-exit', null] as const)('uses the authorized boundary action %s', action => {
	expect(mtDungeonBoundaryAction({ suspended: false, boundaryAction: action })).toBe(action);
	expect(mtDungeonBoundaryAction({ suspended: true, boundaryAction: action })).toBeNull();
});
