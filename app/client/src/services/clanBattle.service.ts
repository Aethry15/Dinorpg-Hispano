import type {
	ClanBattleMoveResponse,
	ClanBattleReplay,
	ClanBattleSummary,
	ClanBattleView
} from '@dinorpg/core/models/clan/clanBattle.js';
import type { ClanChampionshipOverview } from '@dinorpg/core/models/clan/clanChampionship.js';

import { api } from '../utils/http';

export const ClanBattleService = {
	async getChampionship(): Promise<ClanChampionshipOverview> {
		return api.get<ClanChampionshipOverview>('/clan-battle/championship');
	},
	async registerChampionship(): Promise<ClanChampionshipOverview> {
		return api.post<ClanChampionshipOverview>('/clan-battle/championship/register', {});
	},
	async getBattle(battleId: number): Promise<ClanBattleView> {
		return api.get<ClanBattleView>(`/clan-battle/${battleId}`);
	},
	async getReplay(battleId: number): Promise<ClanBattleReplay> {
		return api.get<ClanBattleReplay>(`/clan-battle/${battleId}/replay`);
	},
	async getClanBattles(clanId: number): Promise<{ battles: ClanBattleSummary[] }> {
		return api.get<{ battles: ClanBattleSummary[] }>(`/clan-battle/clan/${clanId}`);
	},
	async join(battleId: number, dinozId: number): Promise<ClanBattleView> {
		return api.post<ClanBattleView>(`/clan-battle/${battleId}/join`, { dinozId });
	},
	async leave(battleId: number, dinozId: number): Promise<ClanBattleView> {
		return api.post<ClanBattleView>(`/clan-battle/${battleId}/leave`, { dinozId });
	},
	async move(battleId: number, dinozId: number, x: number, y: number): Promise<ClanBattleMoveResponse> {
		return api.post<ClanBattleMoveResponse>(`/clan-battle/${battleId}/move`, { dinozId, x, y });
	}
};
