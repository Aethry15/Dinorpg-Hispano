import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FightService } from '../../src/services/fight.service';
import {
	directFightOperationKey,
	newDirectFightOperationId,
	readDirectFightOperation
} from '../../src/utils/fightOperation';
import { withoutFightReceiptFragment } from '../../src/utils/fightReceiptLocation';
import { fightReceiptHash, parseFightReceiptReference, readFightReceipt } from '../../src/utils/fightReceiptRecovery';
import { api } from '../../src/utils/http';

vi.mock('../../src/utils/http', () => ({ api: { post: vi.fn(), put: vi.fn() } }));

const ids = ['c528edba-34b5-4122-8f66-d020e4142703', 'c528edba-34b5-4122-8f66-d020e4142704'] as const;
const account = 'account';
const dinozId = 42;
const key = directFightOperationKey(account, dinozId);
const result = {
	result: true,
	place: PlaceEnum.DINOVILLE,
	goldEarned: 0,
	xpEarned: 0,
	levelUp: false,
	totalHpLost: 0,
	hpLost: [],
	itemsUsed: [],
	fighters: [
		{
			id: 1,
			name: 'Pip',
			type: FighterType.DINOZ,
			display: 'dinoz:pip',
			attacker: true,
			maxHp: 100,
			startingHp: 100,
			energy: 100,
			maxEnergy: 100,
			energyRecovery: 1
		}
	],
	history: [{ action: 'arrive', fid: 1 }]
};

beforeEach(() => {
	const data = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key)
	});
	vi.stubGlobal('navigator', {});
	vi.stubGlobal('crypto', { randomUUID: vi.fn().mockReturnValueOnce(ids[0]).mockReturnValue(ids[1]) });
	vi.mocked(api.put).mockReset();
	vi.mocked(api.post).mockReset();
});

describe('ordinary fight operation in the browser', () => {
	it('keeps the ID and parameters after a lost response and service reload', async () => {
		vi.mocked(api.put).mockRejectedValueOnce(new Error('socket closed')).mockResolvedValueOnce(result);
		vi.mocked(api.post).mockResolvedValueOnce(result);
		await expect(FightService.processFight(account, dinozId, true)).rejects.toThrow('socket closed');
		expect(readDirectFightOperation(localStorage, key, dinozId)).toEqual({
			operationId: ids[0],
			dinozId,
			autoReequip: true
		});
		vi.resetModules();
		const { FightService: reloaded } = await import('../../src/services/fight.service');
		const recovered = await reloaded.processFight(account, dinozId, false, true);
		expect(recovered?.fight).toEqual(result);
		expect(api.put).toHaveBeenCalledTimes(1);
		expect(api.post).toHaveBeenCalledWith('/fight/receipt', { kind: 'ordinary', operationId: ids[0], dinozId });
		expect(reloaded.hasPendingDirectFight(account, dinozId)).toBe(true);
		reloaded.acknowledgeFight(account, recovered!.operation!);
		expect(reloaded.hasPendingDirectFight(account, dinozId)).toBe(false);
		await reloaded.processFight(account, dinozId);
		expect(api.put).toHaveBeenNthCalledWith(2, '/fight/42', {
			operationId: ids[1],
			dinozId,
			autoReequip: false
		});
	});

	it('recovers by exact reference after storage was lost and never falls back to a new operation', async () => {
		let durableHash = '';
		vi.mocked(api.put).mockImplementationOnce(async () => {
			expect(durableHash).toBe('#fight-receipt=ordinary:42:' + ids[0]);
			throw new Error('socket closed');
		});
		await expect(
			FightService.processFight(account, dinozId, true, false, async operation => {
				durableHash = fightReceiptHash({ kind: 'ordinary', dinozId, operationId: operation.operationId });
			})
		).rejects.toThrow('socket closed');
		localStorage.removeItem(key);
		vi.resetModules();
		const helpers = await import('../../src/utils/fightReceiptRecovery');
		const reference = helpers.parseFightReceiptReference(durableHash);
		expect(reference).toEqual({ kind: 'ordinary', dinozId, operationId: ids[0] });
		vi.mocked(api.post).mockResolvedValueOnce(result);
		await expect(helpers.readFightReceipt(reference!)).resolves.toEqual(result);
		vi.mocked(api.post).mockRejectedValueOnce(new Error('unconfirmed'));
		await expect(helpers.readFightReceipt(reference!)).rejects.toThrow('unconfirmed');
		expect(api.put).toHaveBeenCalledTimes(1);
		expect(localStorage.getItem(key)).toBeNull();
	});

	it('requires the type, Dinoz and full UUID, and refuses to display a malformed response', async () => {
		for (const input of ['42', 'ordinary:42', ids[0], 'guardian:2147483648:' + ids[0]])
			expect(parseFightReceiptReference(input)).toBeNull();
		const reference = parseFightReceiptReference('guardian:42:' + ids[1]);
		expect(reference).toEqual({ kind: 'guardian', dinozId, operationId: ids[1] });
		vi.mocked(api.post).mockResolvedValueOnce({ result: true });
		await expect(readFightReceipt(reference!)).resolves.toBeNull();
		expect(api.put).not.toHaveBeenCalled();
	});

	it('keeps fight references out of return URLs while preserving normal fragments and queries', () => {
		const hash = '#fight-receipt=ordinary:42:' + ids[0];
		const encodedHash = hash.replace('#fight', '#%66ight');
		const route = '/fight/42?returnTo=2';
		expect(withoutFightReceiptFragment(route + hash, hash)).toBe(route);
		expect(withoutFightReceiptFragment(route + encodedHash, encodedHash)).toBe(route);
		expect(withoutFightReceiptFragment('/fight/42#chapter', '#chapter')).toBe('/fight/42#chapter');
	});

	it('generates a UUIDv4 with browser cryptography when randomUUID is unavailable', () => {
		vi.stubGlobal('crypto', { getRandomValues: (data: Uint8Array) => data.fill(0xff) });
		expect(newDirectFightOperationId()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
	});

	it('never creates a voluntary operation from an empty recovery request', async () => {
		expect(await FightService.processFight(account, dinozId, false, true)).toBeNull();
		expect(api.put).not.toHaveBeenCalled();
	});

	it('scopes recovery to the account and preserves a newer operation against an old acknowledgment', async () => {
		vi.mocked(api.put).mockResolvedValue(result);
		const first = await FightService.processFight(account, dinozId);
		expect(FightService.hasPendingDirectFight('another account', dinozId)).toBe(false);
		FightService.acknowledgeFight(account, first!.operation!);
		const next = await FightService.processFight(account, dinozId);
		FightService.acknowledgeFight(account, first!.operation!);
		expect(readDirectFightOperation(localStorage, key, dinozId)).toEqual(next!.operation);
	});

	it('only dispatches a special fight after an explicit server response and never retries it as an ordinary operation', async () => {
		vi.mocked(api.put)
			.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: 'directFightSpecial' } } })
			.mockRejectedValueOnce(new Error('special socket closed'));
		await expect(FightService.processFight(account, dinozId)).rejects.toThrow('special socket closed');
		expect(api.put).toHaveBeenNthCalledWith(2, '/fight/42', {
			operationId: ids[0],
			dinozId,
			autoReequip: false,
			mode: 'special'
		});
		expect(await FightService.processFight(account, dinozId, false, true)).toBeNull();
		expect(api.put).toHaveBeenCalledTimes(2);
	});
});
