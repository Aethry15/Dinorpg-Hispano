import { describe, expect, it, vi } from 'vitest';

import { assertMtDungeonAvailable, isMtDungeonSuspended } from '../../../src/Dungeon/mtDungeonSuspension.js';

const flags = vi.hoisted(() => ({ activeFeatures: [] as string[] }));
vi.mock(import('../../../src/config/game.config.js'), () => ({ default: { world: flags } }) as never);

describe('MT dungeon suspension policy', () => {
	it('suspends exactly the three Monster Island dungeon IDs and their stages', () => {
		flags.activeFeatures = ['cavmagnet', 'katatombs'];
		for (const mapId of ['mbegin', 'mquetz_1', 'mcuzco_2']) {
			expect(isMtDungeonSuspended(mapId)).toBe(true);
			expect(() => assertMtDungeonAvailable(mapId)).toThrowError(
				expect.objectContaining({
					code: 'monisl-disabled',
					statusCode: 409
				})
			);
		}
		for (const mapId of ['stepp_0', 'katak_0', 'labo_0', 'mcuzcoother_0']) {
			expect(isMtDungeonSuspended(mapId)).toBe(false);
			expect(() => assertMtDungeonAvailable(mapId)).not.toThrow();
		}
	});

	it('reads current feature configuration on every call', () => {
		flags.activeFeatures = [];
		expect(isMtDungeonSuspended('mcuzco_2')).toBe(true);
		flags.activeFeatures = ['monisl'];
		expect(isMtDungeonSuspended('mcuzco_2')).toBe(false);
		flags.activeFeatures = [];
		expect(isMtDungeonSuspended('mcuzco_2')).toBe(true);
	});
});
