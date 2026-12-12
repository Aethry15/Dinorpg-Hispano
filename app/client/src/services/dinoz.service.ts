import type { DigResponse } from '@dinorpg/core/models/dinoz/digTreasure.js';
import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import type { UnfreezeDinozResponse } from '@dinorpg/core/models/dinoz/dinozRest.js';
import type { ManageDinozPageData } from '@dinorpg/core/models/dinoz/manageDinoz.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import type { ItemFeedBack } from '@dinorpg/core/models/items/itemFeedback.js';
import type { AxiosRequestConfig } from 'axios';
import axios from 'axios';

import { userStore } from '../store/userStore';
import {
	acknowledgeDirectFightOperation,
	newDirectFightOperationId,
	readDirectFightOperation,
	startDirectFightOperation
} from '../utils/fightOperation';
import { api } from '../utils/http';

function towerKey(dinozId: number) {
	return `tower-guardian:v1:${userStore().id}:${dinozId}`;
}

export const DinozService = {
	setDinozName(id: number, newName: string): Promise<void> {
		return api.put<void>(`/dinoz/setname/${id}`, {
			name: newName
		});
	},
	getDinozFiche(id: number, config?: AxiosRequestConfig): Promise<DinozFiche> {
		return api.get<DinozFiche>(`/dinoz/fiche/${id}`, config);
	},
	getDinozMenu(config?: AxiosRequestConfig): Promise<DinozFiche[]> {
		return api.get('/dinoz/menu', config);
	},
	setSkillState(id: number, skillId: number, skillState: boolean): Promise<boolean> {
		return api.patch<boolean>(`/dinoz/setskillstate/${id}`, {
			skillId,
			skillState
		});
	},
	useIrma(dinozId: number): Promise<ItemFeedBack> {
		return api.post<ItemFeedBack>(`/dinoz/${dinozId}/irma`);
	},
	useIrmaBatch(dinozId: number): Promise<ItemFeedBack> {
		return api.post<ItemFeedBack>(`/dinoz/${dinozId}/irma5`);
	},
	pendingTowerFight(dinozId: number) {
		return readDirectFightOperation(localStorage, towerKey(dinozId), dinozId);
	},
	async move(
		dinozId: number,
		placeId: number,
		autoReequip = false
	): Promise<{ fight: FightResult; operationId?: string }> {
		if (placeId !== PlaceEnum.TOUR_SOMBRE_ENTREE) {
			const fight = await api.put<FightResult>('/dinoz/move', { placeId, dinozId, autoReequip });
			return { fight };
		}
		const key = towerKey(dinozId);
		const reserve = () => startDirectFightOperation(localStorage, key, dinozId, autoReequip, newDirectFightOperationId);
		const operation = navigator.locks ? await navigator.locks.request(key, reserve) : reserve();
		try {
			const fight = await api.put<FightResult>('/dinoz/move', { ...operation, placeId });
			return { fight, operationId: operation.operationId };
		} catch (error) {
			if (axios.isAxiosError(error) && [400, 422].includes(error.response?.status ?? 0)) {
				acknowledgeDirectFightOperation(localStorage, key, operation);
			}
			throw error;
		}
	},
	acknowledgeTowerFight(dinozId: number, operationId: string): void {
		const key = towerKey(dinozId);
		const operation = readDirectFightOperation(localStorage, key, dinozId);
		if (operation?.operationId === operationId) acknowledgeDirectFightOperation(localStorage, key, operation);
	},
	resurrectDinoz(dinozId: number): Promise<void | ItemFeedBack> {
		return api.put<void | ItemFeedBack>(`/dinoz/resurrect/${dinozId}`);
	},
	reincarnate(dinozId: number, keepSeed: boolean = false): Promise<void> {
		return api.put<void>(`/dinoz/reincarnate/${dinozId}`, { keepSeed });
	},
	follow(dinozId: number, targetId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/follow/${targetId}`);
	},
	unfollow(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/unfollow`);
	},

	disband(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/disband`);
	},
	changeLeader(followerId: number, currentLeaderId: number): Promise<void> {
		return api.post<void>(`/dinoz/${followerId}/change/${currentLeaderId}`);
	},
	restDinoz(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/rest`);
	},
	stopRestDinoz(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/stop-rest`);
	},
	dig(dinozId: number): Promise<DigResponse> {
		return api.get<DigResponse>(`/dinoz/dig/${dinozId}`);
	},
	congel(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/freeze`);
	},
	stopCongel(dinozId: number): Promise<UnfreezeDinozResponse> {
		return api.post<UnfreezeDinozResponse>(`/dinoz/${dinozId}/unfreeze`);
	},
	getDinozToManage(): Promise<ManageDinozPageData> {
		return api.get<ManageDinozPageData>('/dinoz/manage');
	},
	updateOrders(dinozIds: number[]): Promise<ManageDinozPageData> {
		return api.patch<ManageDinozPageData>('/dinoz/orders', {
			dinozIds
		});
	},
	stopConcentration(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/stop-concentration`);
	},
	enterPortal(dinozId: number): Promise<void> {
		return api.post<void>(`/dinoz/${dinozId}/enter-portal`);
	},
	devourerAttack(dinozId: number): Promise<{ success: boolean; fight: FightResult | null; victory: boolean }> {
		return api.post(`/dinoz/${dinozId}/devourer/attack`);
	},
	devourerDefendStop(dinozId: number): Promise<{ success: boolean }> {
		return api.post(`/dinoz/${dinozId}/devourer/stop`);
	}
};
