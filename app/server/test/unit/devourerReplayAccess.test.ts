import { describe, expect, it } from 'vitest';

import { archivedFightVisibility, canReadDevourerReplay } from '../../src/Devourer/devourerReplayAccess.js';

const fight = { userId: 'archive-owner', leftUserId: 'attacker', rightUserId: 'defender' };

describe('DEV-N10 replay authorization', () => {
	it.each(['attacker', 'defender', 'archive-owner'])('allows only the associated account %s its replay', id => {
		expect(canReadDevourerReplay({ id, name: 'Player', role: 'PLAYER' }, fight)).toBe(true);
	});

	it.each(['ADMIN', 'SUPER_ADMIN'] as const)('keeps authorized %s access', role => {
		const viewer = { id: 'other', name: 'Staff', role };
		expect(canReadDevourerReplay(viewer, fight)).toBe(true);
		expect(archivedFightVisibility(viewer)).toEqual({});
	});

	it.each(['PLAYER', 'MODERATOR'] as const)('excludes territorial replays from unrelated %s', role => {
		const viewer = { id: 'other', name: 'Player', role };
		expect(canReadDevourerReplay(viewer, fight)).toBe(false);
		expect(archivedFightVisibility(viewer)).toEqual({
			OR: [{ devourerPlaceId: null }, { userId: 'other' }, { leftUserId: 'other' }, { rightUserId: 'other' }]
		});
	});
});
