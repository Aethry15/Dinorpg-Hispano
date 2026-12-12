import type {
	ClanRankingEntry,
	DojoRankingEntry,
	EventClanRankingEntry,
	EventPlayerRankingEntry,
	EventRankingResponse,
	MonsterHuntRankingEdition,
	MonsterHuntRankingResponse,
	RankingEntry,
	RankingPositionResponse
} from '@dinorpg/core/models/ranking/rankingEntry.js';

import { api } from '../utils/http';

export const RankingService = {
	getRanking(sort: string, page: number): Promise<RankingEntry[]> {
		return api.get<RankingEntry[]>(`/ranking/list/${sort}/${page}`);
	},
	getClanRanking(sort: string, page: number, silent = false): Promise<ClanRankingEntry[]> {
		return api.get<ClanRankingEntry[]>(`/ranking/clan/${sort}/${page}`, { silent });
	},
	getPositionRanking(userId: string): Promise<RankingPositionResponse> {
		return api.get<RankingPositionResponse>(`/ranking/position/${encodeURIComponent(userId)}`);
	},
	getDojoRanking(sort: string, page: number): Promise<DojoRankingEntry[]> {
		return api.get<DojoRankingEntry[]>(`/ranking/list/${sort}/${page}`);
	},
	getEventPlayersRanking(
		eventId: string,
		page: number,
		edition?: number,
		silent = false
	): Promise<EventRankingResponse<EventPlayerRankingEntry>> {
		const query = edition ? `?edition=${edition}` : '';
		return api.get<EventRankingResponse<EventPlayerRankingEntry>>(`/ranking/event/players/${eventId}/${page}${query}`, {
			silent
		});
	},
	getEventClansRanking(
		eventId: string,
		page: number,
		edition?: number,
		silent = false
	): Promise<EventRankingResponse<EventClanRankingEntry>> {
		const query = edition ? `?edition=${edition}` : '';
		return api.get<EventRankingResponse<EventClanRankingEntry>>(`/ranking/event/clans/${eventId}/${page}${query}`, {
			silent
		});
	},
	getEventRankingEditions(eventId: string): Promise<{
		eventId: string;
		editions: number[];
	}> {
		return api.get(`/ranking/event/${eventId}/editions`);
	},
	getMonsterHuntEditions(): Promise<{
		editions: MonsterHuntRankingEdition[];
	}> {
		return api.get('/ranking/monster-hunt/editions');
	},
	getMonsterHuntRanking(huntId: string, page: number): Promise<MonsterHuntRankingResponse> {
		return api.get(`/ranking/monster-hunt/${encodeURIComponent(huntId)}/${page}`);
	},
	getMonsterHuntUserRank(
		huntId: string,
		userId: string
	): Promise<{
		position: number;
		points: number;
		objects: number;
	} | null> {
		return api.get(`/ranking/monster-hunt/${encodeURIComponent(huntId)}/player/${encodeURIComponent(userId)}`);
	}
};
