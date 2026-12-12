import type {
	MissionInteractionCompleteResponse,
	MissionInteractionStartResponse,
	PepperMissionStep
} from '@dinorpg/core/models/missions/missionInteraction.js';
import type {
	DinozMissionDetailResponse,
	DinozMissionGroupResponse,
	PmiMissionAccountOverview,
	PmiMissionGroup,
	StartDinozMissionResponse,
	StopDinozMissionResponse
} from '@dinorpg/core/models/missions/missionResponse.js';
import axios from 'axios';

import {
	acknowledgeDirectFightOperation,
	newDirectFightOperationId,
	startDirectFightOperation
} from '../utils/fightOperation';
import { api } from '../utils/http';

export const MissionService = {
	getPmiAccountOverview(signal?: AbortSignal): Promise<PmiMissionAccountOverview> {
		return api.get<PmiMissionAccountOverview>('/missions/pmi', { signal });
	},
	getPmiOverview(dinozId: number, signal?: AbortSignal): Promise<PmiMissionGroup[]> {
		return api.get<PmiMissionGroup[]>(`/missions/dinoz/${dinozId}/pmi`, { signal });
	},
	getDinozMissionGroup(dinozId: number, group: string): Promise<DinozMissionGroupResponse> {
		return api.get<DinozMissionGroupResponse>(`/missions/dinoz/${dinozId}/groups/${group}`);
	},
	getDinozMissionDetail(dinozId: number, missionKey: string): Promise<DinozMissionDetailResponse> {
		return api.get<DinozMissionDetailResponse>(`/missions/dinoz/${dinozId}/mission/${missionKey}`);
	},
	startDinozMission(dinozId: number, missionKey: string): Promise<StartDinozMissionResponse> {
		return api.post<StartDinozMissionResponse>(`/missions/dinoz/${dinozId}/mission/${missionKey}/start`);
	},
	stopDinozMission(dinozId: number, missionKey: string): Promise<StopDinozMissionResponse> {
		return api.post<StopDinozMissionResponse>(`/missions/dinoz/${dinozId}/mission/${missionKey}/stop`);
	},
	/** Opens the chest of an NPC's mission list the account completed (300 of Witch Lola's potions). */
	claimNpcMissionChest(dinozId: number, group: string): Promise<{ potions: number; npcNameKey: string }> {
		return api.post<{ potions: number; npcNameKey: string }>(
			`/missions/dinoz/${dinozId}/npc-chest/${encodeURIComponent(group)}`
		);
	},
	async startAction(
		dinozId: number,
		autoReequip = false,
		userId?: string | null
	): Promise<MissionInteractionStartResponse> {
		const url = `/missions/dinoz/${dinozId}/mission/action/start`;
		if (!userId) return api.post<MissionInteractionStartResponse>(url, { autoReequip });
		const key = `mission-action:${userId}:${dinozId}`;
		const reserve = () =>
			startDirectFightOperation(sessionStorage, key, dinozId, autoReequip, newDirectFightOperationId);
		const operation = navigator.locks ? await navigator.locks.request(key, reserve) : reserve();
		try {
			const result = await api.post<MissionInteractionStartResponse>(url, operation);
			acknowledgeDirectFightOperation(sessionStorage, key, operation);
			return result;
		} catch (error) {
			if (axios.isAxiosError(error) && error.response && error.response.status < 500) {
				acknowledgeDirectFightOperation(sessionStorage, key, operation);
			}
			throw error;
		}
	},
	completeAction(
		dinozId: number,
		trigger: 'manual' | 'fight_victory' = 'manual',
		pepperStep?: PepperMissionStep
	): Promise<MissionInteractionCompleteResponse> {
		return api.post<MissionInteractionCompleteResponse>(`/missions/dinoz/${dinozId}/mission/action/complete`, {
			trigger,
			...(pepperStep ? { pepperStep } : {})
		});
	}
};
