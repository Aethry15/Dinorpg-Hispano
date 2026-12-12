import { api } from '../utils/http';

interface OwnedDevourerDefender {
	id: number;
	name: string;
	level: number;
	display: string;
}

export interface DevourerTerritoryResponse {
	ownerName: string | null;
	attacksLeft: number;
	myDefenders?: OwnedDevourerDefender[];
}

export interface DevourerHistoryEntry {
	id?: string;
	createdDate: string;
	result: boolean;
	leftUser: { id: string; name: string } | null;
	rightUser: { id: string; name: string } | null;
}

export interface DevourerHistoryResponse {
	fights: DevourerHistoryEntry[];
	total: number;
}

export const DevourerService = {
	getTerritory(placeId: number): Promise<DevourerTerritoryResponse> {
		return api.get<DevourerTerritoryResponse>(`/devourer/${placeId}`);
	},
	getHistory(placeId: number, page: number = 1): Promise<DevourerHistoryResponse> {
		return api.get<DevourerHistoryResponse>(`/devourer/${placeId}/history?page=${page}`);
	}
};

export default DevourerService;
