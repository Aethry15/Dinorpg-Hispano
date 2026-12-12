import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { shallowMount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import { NavigationFailureType } from 'vue-router';

import WorldMap from '../../src/components/common/WorldMap.vue';
import { DinozService } from '../../src/services/dinoz.service.js';
import { sessionStore } from '../../src/store/sessionStore.js';
import { useTutorialStore } from '../../src/store/tutorialStore.js';
import { userStore } from '../../src/store/userStore.js';
import { fightReceiptHash } from '../../src/utils/fightReceiptRecovery.js';
import { api } from '../../src/utils/http.js';

const dinozId = 192;
const owner = 'tower-owner';
const operationId = '8ec7a9e3-477f-4a43-8464-3e4f90dd405a';
const otherOperationId = '8ec7a9e3-477f-4a43-8464-3e4f90dd405b';
const storageKey = `tower-guardian:v1:${owner}:${dinozId}`;
const hash = fightReceiptHash({ kind: 'tower', dinozId, operationId });
const result: Partial<FightResult> = { result: true, xpEarned: 144, goldEarned: 833 };

function pending(id = operationId) {
	localStorage.setItem(storageKey, JSON.stringify({ operationId: id, dinozId, autoReequip: false }));
}

function render() {
	const pinia = createPinia().use(piniaPluginPersistedstate);
	const push = vi.fn().mockResolvedValue(undefined);
	const put = vi.spyOn(api, 'put').mockResolvedValue(result);
	const acknowledge = vi.spyOn(DinozService, 'acknowledgeTowerFight');
	const user = userStore(pinia);
	user.id = owner;
	vi.spyOn(useTutorialStore(pinia), 'load').mockResolvedValue(undefined);

	const wrapper = shallowMount(WorldMap, {
		props: {
			dinozData: {
				id: dinozId,
				placeId: PlaceEnum.TOUR_SOMBRE,
				borderPlace: [PlaceEnum.TOUR_SOMBRE_ENTREE],
				state: null
			} as DinozFiche
		},
		global: {
			plugins: [pinia],
			mocks: { $router: { push }, $toast: { open: vi.fn() }, $t: (key: string) => key, getImgURL: () => '' }
		}
	});
	return { wrapper, session: sessionStore(pinia), push, put, acknowledge, user };
}

describe('Tower Guardian fight handoff', () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
		pending();
	});

	it('binds the result before opening the player and keeps it after session-store reload', async () => {
		const { wrapper, session, push, put, acknowledge } = render();
		push.mockImplementation(async () => {
			expect(session.peekFightReceipt(owner, hash)).toEqual(result);
		});

		await wrapper.vm.moveTo(PlaceEnum.TOUR_SOMBRE_ENTREE);

		expect(put).toHaveBeenCalledWith('/dinoz/move', {
			dinozId,
			operationId,
			placeId: PlaceEnum.TOUR_SOMBRE_ENTREE,
			autoReequip: false
		});
		expect(push).toHaveBeenCalledWith({ name: 'FightPage', params: { dinozId: String(dinozId) }, hash });
		expect(acknowledge).toHaveBeenCalledWith(dinozId, operationId);
		expect(localStorage.getItem(storageKey)).toBeNull();
		expect(session.peekFightReceipt('other-owner', hash)).toBeUndefined();

		const reloadedPinia = createPinia().use(piniaPluginPersistedstate);
		createApp({}).use(reloadedPinia);
		expect(sessionStore(reloadedPinia).peekFightReceipt(owner, hash)).toEqual(result);
		wrapper.unmount();
	});

	it('uses the reference of the returned result if another tab replaces the pending operation', async () => {
		const { wrapper, session, push, put } = render();
		put.mockImplementationOnce(async () => {
			pending(otherOperationId);
			return result;
		});

		await wrapper.vm.moveTo(PlaceEnum.TOUR_SOMBRE_ENTREE);

		expect(push).toHaveBeenCalledWith({ name: 'FightPage', params: { dinozId: String(dinozId) }, hash });
		expect(session.peekFightReceipt(owner, hash)).toEqual(result);
		expect(DinozService.pendingTowerFight(dinozId)?.operationId).toBe(otherOperationId);
		wrapper.unmount();
	});

	it('retains the pending fight if navigation is aborted', async () => {
		const { wrapper, push, acknowledge } = render();
		push.mockResolvedValue({ type: NavigationFailureType.aborted });

		await wrapper.vm.moveTo(PlaceEnum.TOUR_SOMBRE_ENTREE);

		expect(acknowledge).not.toHaveBeenCalled();
		expect(DinozService.pendingTowerFight(dinozId)?.operationId).toBe(operationId);
		wrapper.unmount();
	});

	it('does not expose the result if the account changes during the request', async () => {
		const { wrapper, user, session, put, push, acknowledge } = render();
		put.mockImplementationOnce(async () => {
			user.id = 'other-owner';
			return result;
		});

		await wrapper.vm.moveTo(PlaceEnum.TOUR_SOMBRE_ENTREE);

		expect(push).not.toHaveBeenCalled();
		expect(acknowledge).not.toHaveBeenCalled();
		expect(session.getFightResult).toBeUndefined();
		expect(localStorage.getItem(storageKey)).not.toBeNull();
		wrapper.unmount();
	});
});
