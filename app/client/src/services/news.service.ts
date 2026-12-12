import type { Language } from '@dinorpg/core/models/config/language.js';
import type { NewsType, PublicNewsListItem } from '@dinorpg/core/models/news/news.js';
import type { ToggleNewsLikeResult, VotePollResult } from '@dinorpg/core/models/news/newsInput.js';

import { api, API_BASE } from '../utils/http';

export interface OfficialNewsItem {
	id: number;
	type: NewsType;
	likes: number;
	likedByMe: boolean;
	category: 'announcement' | 'update' | 'maintenance' | 'event' | 'compensation' | 'notice';
	title: string;
	content: string;
	publishedAt: string;
	thumbnail?: 'founder-gem' | 'clan-championship' | null;
	imageVersion?: string | null;
	poll: {
		id: number;
		endAt: string;
		isActive: boolean;
		myVoteOptionId: number | null;
		options: { id: number; label: string; votes: number }[];
	} | null;
}

export const NewsService = {
	getOfficialPage(page: number, lang: Language) {
		return api.get<OfficialNewsItem[]>(`/news/page/${page}`, { params: { lang } });
	},
	setOfficialLike(newsId: number, liked: boolean) {
		return api.put<ToggleNewsLikeResult>('/news/' + newsId + '/like', { liked });
	},
	voteOfficialPoll(pollId: number, optionId: number, lang: Language) {
		return api.post<{ success: true }>(`/news/polls/${pollId}/vote/${optionId}`, undefined, { params: { lang } });
	},
	getNewsPage(page: number, lang: Language): Promise<PublicNewsListItem[]> {
		return api.get<PublicNewsListItem[]>(`/news/page/${page}`, {
			params: { lang }
		});
	},
	getImageUrl(newsId: number, version?: string): string {
		const url = `${API_BASE}/news/${newsId}/image`;
		return version ? `${url}?v=${encodeURIComponent(version)}` : url;
	},
	toggleLike(newsId: number): Promise<ToggleNewsLikeResult> {
		return api.post<ToggleNewsLikeResult>(`/news/${newsId}/like`);
	},
	voteToPoll(pollId: number, optionId: number): Promise<VotePollResult> {
		return api.post<VotePollResult>(`/news/polls/${pollId}/vote/${optionId}`);
	}
};
