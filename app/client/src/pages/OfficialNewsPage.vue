<template>
	<section class="official-news" :aria-label="t('officialNews.title')" :aria-busy="loading">
		<TitleHeader :title="t('pageTitle.news')" :header="t('newsPage.title')" />
		<GameNewsEditor v-if="player.isLogged && player.id" :key="player.id" @updated="load(1)" />
		<p v-if="loadError" class="official-news__status" role="alert">
			<span>{{ t('officialNews.loadError') }}</span>
			<button class="official-news__action" type="button" @click="load(failedPage)">
				{{ t('officialNews.retry') }}
			</button>
		</p>
		<p v-else-if="!loading && !articles.length" class="official-news__status" role="status">
			{{ t('officialNews.empty') }}
		</p>
		<article v-for="article in articles" :key="article.id" class="official-news__article">
			<header class="official-news__header">
				<div
					class="official-news__thumbnail"
					:class="{
						'official-news__thumbnail--gift':
							!article.imageVersion && !article.thumbnail && article.type === 'event_christmas',
						'official-news__thumbnail--notice':
							!article.imageVersion && !article.thumbnail && article.type !== 'event_christmas'
					}"
					aria-hidden="true"
				>
					<img
						v-if="article.imageVersion"
						:src="NewsService.getImageUrl(article.id, article.imageVersion)"
						alt=""
						width="80"
						height="80"
						loading="lazy"
					/>
					<img v-else-if="article.thumbnail === 'founder-gem'" :src="founderGem" alt="" width="80" height="80" />
				</div>
				<div class="official-news__heading">
					<h2>
						<button
							class="official-news__toggle"
							type="button"
							:aria-expanded="expanded.has(article.id)"
							:aria-controls="`official-news-content-${article.id}`"
							@click="toggleArticle(article.id)"
						>
							{{ article.title }}
						</button>
					</h2>
					<div class="official-news__meta">
						<time :datetime="article.publishedAt">{{ dateFormat.format(new Date(article.publishedAt)) }}</time>
						<span class="official-news__category">{{ t(`officialNews.category.${article.category}`) }}</span>
					</div>
				</div>
				<button
					class="official-news__reaction"
					type="button"
					:aria-label="reactionText(article.likes)"
					:aria-pressed="article.likedByMe"
					:aria-disabled="!player.isLogged || reacting.has(article.id)"
					:title="!player.isLogged ? reactionLabels.signIn : reactionText(article.likes)"
					@click="react(article)"
				>
					<span class="official-news__reaction-symbol" aria-hidden="true"></span>
					{{ article.likes }}
				</button>
			</header>
			<p v-if="reactionError === article.id" class="official-news__notice" role="alert">
				{{ reactionLabels.error }}
			</p>
			<div v-if="expanded.has(article.id)" :id="`official-news-content-${article.id}`" class="official-news__content">
				<img
					v-if="article.thumbnail === 'clan-championship'"
					class="official-news__picture"
					:src="clanChampionship"
					alt=""
					width="1036"
					height="520"
					loading="lazy"
				/>
				<template v-for="(block, index) in structuredContent.get(article.id)" :key="index">
					<h3 v-if="block.kind === 'heading'" class="official-news__subheading">{{ block.text }}</h3>
					<ul v-else-if="block.kind === 'list'" class="official-news__content-list">
						<li v-for="(item, itemIndex) in block.items" :key="itemIndex">{{ item }}</li>
					</ul>
					<p v-else class="official-news__body">{{ block.text }}</p>
				</template>
				<fieldset v-if="article.poll" class="official-news__poll">
					<legend>{{ t('officialNews.poll') }}</legend>
					<p v-if="!article.poll.isActive">{{ t('officialNews.pollClosed') }}</p>
					<p v-else-if="!player.isLogged">{{ t('officialNews.signInToVote') }}</p>
					<ul role="list">
						<li v-for="option in article.poll.options" :key="option.id">
							<button
								v-if="article.poll.isActive && player.isLogged"
								class="official-news__option"
								type="button"
								:aria-pressed="article.poll.myVoteOptionId === option.id"
								:disabled="voting.has(article.poll.id)"
								@click="vote(article.poll, option.id)"
							>
								{{ option.label }}
							</button>
							<span v-else class="official-news__option">{{ option.label }}</span>
							<span class="official-news__votes">{{ t('officialNews.votes', { count: option.votes }) }}</span>
						</li>
					</ul>
					<p v-if="voteError === article.poll.id" role="alert">{{ t('officialNews.voteError') }}</p>
				</fieldset>
				<button
					class="official-news__reaction-detail"
					type="button"
					:aria-label="reactionText(article.likes)"
					:aria-pressed="article.likedByMe"
					:aria-disabled="!player.isLogged || reacting.has(article.id)"
					@click="react(article)"
				>
					<span class="official-news__reaction-symbol" aria-hidden="true"></span>
					{{ article.likes }}
				</button>
			</div>
		</article>
		<button
			v-if="more && !loadError"
			class="official-news__action"
			type="button"
			:disabled="loading"
			@click="load(page + 1)"
		>
			{{ t('officialNews.more') }}
		</button>
	</section>
</template>

<script setup lang="ts">
import type { Language } from '@dinorpg/core/models/config/language.js';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import founderGem from '../assets/epicRewards/collec_founder_gem.webp';
import TitleHeader from '../components/utils/TitleHeader.vue';
import GameNewsEditor from '../components/news/GameNewsEditor.vue';
import clanChampionship from '../assets/news/clan_championship.webp';
import { NewsService, type OfficialNewsItem } from '../services/news.service';
import { userStore } from '../store/userStore';
import { parseOfficialNewsContent } from '../utils/officialNewsContent';

const reactionMessages = {
	ES: {
		count: 'Reacciones: {count}',
		signIn: 'Inicia sesión para dar Me gusta',
		error: 'No se pudo guardar la reacción.'
	},
	EN: { count: 'Reactions: {count}', signIn: 'Sign in to like this post', error: 'Could not save the reaction.' },
	FR: {
		count: 'Réactions : {count}',
		signIn: 'Connectez-vous pour aimer cette publication',
		error: 'Impossible d’enregistrer la réaction.'
	},
	DE: {
		count: 'Reaktionen: {count}',
		signIn: 'Melde dich an, um den Beitrag zu liken',
		error: 'Die Reaktion konnte nicht gespeichert werden.'
	}
} satisfies Record<Language, { count: string; signIn: string; error: string }>;

const { t, locale } = useI18n();
const reactionLabels = computed(() => reactionMessages[locale.value as Language] ?? reactionMessages.EN);

function reactionText(count: number) {
	return reactionLabels.value.count.replace('{count}', String(count));
}
const player = userStore();
const articles = ref<OfficialNewsItem[]>([]);
const expanded = ref(new Set<number>());
const page = ref(1);
const more = ref(false);
const loading = ref(false);
const loadError = ref(false);
const failedPage = ref(1);
const voting = ref(new Set<number>());
const voteError = ref<number>();
const reacting = ref(new Set<number>());
const reactionError = ref<number>();
let request = 0;
let pendingPage: Promise<void> | undefined;

const dateFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'long', timeZone: 'UTC' }));
const structuredContent = computed(
	() => new Map(articles.value.map(article => [article.id, parseOfficialNewsContent(article.content)]))
);

function load(nextPage: number) {
	pendingPage = fetchPage(nextPage);
}

async function fetchPage(nextPage: number) {
	const current = ++request;
	loading.value = true;
	loadError.value = false;
	try {
		const batch = await NewsService.getOfficialPage(nextPage, locale.value as Language);
		if (current !== request) return;
		const seen = new Set(articles.value.map(article => article.id));
		articles.value = nextPage === 1 ? batch : [...articles.value, ...batch.filter(article => !seen.has(article.id))];
		if (nextPage === 1) expanded.value = new Set(batch.length ? [batch[0].id] : []);
		page.value = nextPage;
		more.value = batch.length === 10;
	} catch {
		if (current !== request) return;
		failedPage.value = nextPage;
		loadError.value = true;
	} finally {
		if (current === request) loading.value = false;
	}
}

function toggleArticle(id: number) {
	if (expanded.value.has(id)) expanded.value.delete(id);
	else expanded.value.add(id);
}

async function react(article: OfficialNewsItem) {
	const viewerId = player.id;
	if (!player.isLogged || !viewerId || reacting.value.has(article.id)) return;
	reacting.value.add(article.id);
	reactionError.value = undefined;
	try {
		const result = await NewsService.setOfficialLike(article.id, !article.likedByMe);
		await pendingPage;
		const current = articles.value.find(item => item.id === result.newsId);
		if (current && player.id === viewerId) {
			current.likes = result.likes;
			current.likedByMe = result.likedByMe;
		}
	} catch {
		if (player.id === viewerId) reactionError.value = article.id;
	} finally {
		reacting.value.delete(article.id);
	}
}

async function vote(poll: NonNullable<OfficialNewsItem['poll']>, optionId: number) {
	if (voting.value.has(poll.id) || poll.myVoteOptionId === optionId) return;
	voting.value.add(poll.id);
	voteError.value = undefined;
	try {
		await NewsService.voteOfficialPoll(poll.id, optionId, locale.value as Language);
		for (const option of poll.options) {
			if (option.id === optionId) option.votes++;
			if (option.id === poll.myVoteOptionId) option.votes = Math.max(0, option.votes - 1);
		}
		poll.myVoteOptionId = optionId;
	} catch {
		voteError.value = poll.id;
	} finally {
		voting.value.delete(poll.id);
	}
}

watch(
	[locale, () => player.id],
	() => {
		articles.value = [];
		more.value = false;
		voteError.value = undefined;
		reactionError.value = undefined;
		load(1);
	},
	{ immediate: true }
);
</script>

<style lang="scss" scoped>
@use '../style/components/news-card';

.official-news {
	--news-ink: #{news-card.$content-ink};
	--news-gold: #{news-card.$heading-ink};
	--news-border: #b17b42;
	--news-frame: #59321f;
	--news-recess: #673719;
	display: grid;
	justify-items: center;
	gap: 0.75rem;
	width: 100%;
	min-width: 0;
	max-width: 820px;
	margin: 0 auto;
	padding: 0.4rem clamp(0.4rem, 2vw, 0.75rem) 1rem;
	box-sizing: border-box;
	color: var(--news-ink);
	font-family: 'Trebuchet MS', Arial, sans-serif;
	overflow-wrap: anywhere;
}
.official-news > :first-child {
	width: 100%;
	max-width: 518px;
}
.official-news h2 {
	margin: 0;
}
.official-news h2 {
	@include news-card.headline;
	color: var(--news-gold);
	font-size: clamp(1rem, 4.5vw, 20pt);
	line-height: 1.08;
}
.official-news__picture {
	display: block;
	width: 100%;
	height: auto;
	border: 1px solid var(--news-border);
	border-radius: 4px;
	box-sizing: border-box;
	margin-bottom: 0.5rem;
}
.official-news__article {
	@include news-card.frame(100%, 518px);
	box-sizing: border-box;
	min-width: 0;
	border-radius: 0;
	position: relative;
	border-color: #e3af64;
	background:
		radial-gradient(ellipse at 30% 0%, #8d4b25, transparent 64%), linear-gradient(112deg, #793b22, #583019 75%, #482519);
	box-shadow:
		inset 0 0 0 2px #79401e,
		inset 0 0 0 3px #b77a38;
}
.official-news__article::before {
	content: '';
	pointer-events: none;
	position: absolute;
	inset: 5px 6px 5px auto;
	width: 10px;
	border-inline: 1px solid #9c652f;
	background:
		linear-gradient(135deg, transparent 39%, #b78143 40% 49%, transparent 50%) 0 0 / 9px 14px,
		linear-gradient(45deg, transparent 39%, #754421 40% 49%, transparent 50%) 0 7px / 9px 14px;
	opacity: 0.58;
}
.official-news__header {
	display: flex;
	justify-content: space-between;
	position: relative;
	align-items: flex-start;
	gap: 10px;
}
.official-news__heading {
	flex: 1;
	min-width: 0;
}
.official-news button.official-news__toggle {
	padding: 0;
	border: 0;
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
}
.official-news button.official-news__reaction,
.official-news button.official-news__reaction-detail {
	position: relative;
	isolation: isolate;
	display: inline-flex;
	flex: none;
	align-items: center;
	gap: 5px;
	border: 0;
	border-radius: 0;
	background: transparent;
	box-shadow: none;
	color: var(--news-gold);
	font-weight: bold;
	font-variant-numeric: tabular-nums;
}
.official-news button.official-news__reaction {
	width: clamp(65px, 17vw, 112px);
	min-height: 44px;
	margin: 2px -10px 0 0;
	padding: 0 10px 7px;
}
.official-news button.official-news__reaction-detail {
	margin-top: 0.35rem;
	padding: 0 0.5rem 0 0;
}
.official-news__reaction::before,
.official-news__reaction::after {
	content: '';
	position: absolute;
	right: 0;
	z-index: -1;
	pointer-events: none;
}
.official-news__reaction::before {
	inset: 0 0 5px;
	clip-path: polygon(7px 0, 100% 0, 100% 100%, 7px 100%, 0 calc(100% - 7px), 0 7px);
	background: linear-gradient(#efb36b 0 2px, #bb641f 3px, #99420e 86%, #e59f43 92%);
}
.official-news__reaction::after {
	width: 59%;
	height: 10px;
	bottom: -5px;
	clip-path: polygon(0 0, 100% 0, 100% 100%, 11px 100%);
	background: linear-gradient(#c17e29, #e4ac53);
}
.official-news__reaction[aria-disabled='true'],
.official-news__reaction-detail[aria-disabled='true'] {
	cursor: default;
}
.official-news__reaction-symbol {
	display: inline-block;
	flex: 0 0 14px;
	height: 14px;
	clip-path: polygon(50% 0, 94% 50%, 50% 100%, 6% 50%);
	background: conic-gradient(from 45deg, #bfd1d9 0 25%, #405d77 0 50%, #7795b0 0 75%, #e0eced 0);
}
.official-news button[aria-pressed='true'] .official-news__reaction-symbol {
	background: conic-gradient(from 45deg, #ffe99a 0 25%, #9a5824 0 50%, #eb9d3b 0 75%, #fff6cd 0);
}
.official-news__notice {
	margin: 0;
	font-size: 0.8125rem;
}
.official-news__thumbnail {
	position: relative;
	display: grid;
	place-items: center;
	flex: 0 0 auto;
	width: clamp(40px, 14vw, 80px);
	aspect-ratio: 1;
	border: 1px solid #daad5e;
	background: radial-gradient(ellipse at 40% 25%, #b26137, #582c1d 75%);
}
.official-news__thumbnail img {
	display: block;
	width: 100%;
	height: 100%;
	object-fit: contain;
}
.official-news__thumbnail--gift::before {
	content: '';
	position: absolute;
	inset: 42% 26% 20%;
	border: 1px solid #eaa25b;
	border-radius: 2px;
	background:
		linear-gradient(90deg, transparent 40%, #ffe29b 40% 62%, transparent 62%),
		linear-gradient(#cf7040 0 26%, #9d341f 26% 34%, #b74f2d 34%);
	box-shadow: 0 2px 3px #32160e;
}
.official-news__thumbnail--gift::after {
	content: '';
	position: absolute;
	width: 29%;
	height: 20%;
	top: 26%;
	left: 35%;
	background:
		radial-gradient(ellipse at 30% 45%, transparent 20%, #f4bc66 23% 36%, transparent 39%),
		radial-gradient(ellipse at 70% 45%, transparent 20%, #f4bc66 23% 36%, transparent 39%);
}
.official-news__thumbnail--notice::before {
	content: '';
	width: 44%;
	height: 53%;
	border: 1px solid #ffdc93;
	border-radius: 1px 5px 2px 3px;
	background:
		repeating-linear-gradient(transparent 0 7px, #976133 7px 8px) center / 56% 52% no-repeat,
		linear-gradient(105deg, #df9d54, #ffe0a0 72%, #c58a45);
	box-shadow: 2px 2px 1px #3a1d12;
}
.official-news__meta {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.25rem 0.6rem;
	font-size: 0.735rem;
	line-height: 1.35;
	margin-top: 0.15rem;
}
.official-news__category {
	color: var(--news-gold);
	opacity: 0.83;
}
.official-news time {
	color: #f2d79b;
}
.official-news__content {
	@include news-card.body-copy;
	min-width: 0;
	position: relative;
	padding: 0.65rem 0.55rem 0;
}
.official-news__body {
	margin: 0;
	white-space: pre-wrap;
}
.official-news__body + .official-news__body,
.official-news__content-list + .official-news__body {
	margin-top: 0.6rem;
}
.official-news__subheading {
	color: var(--news-gold);
	font-size: 1rem;
	margin: 0.6rem 0 0.2rem;
}
.official-news__content-list {
	margin: 0.1rem 0 0;
	padding-inline-start: 1.25rem;
}
.official-news__content-list li + li {
	margin-top: 0.12rem;
}
.official-news__poll {
	min-inline-size: 0;
	margin: 0.8rem 0 0;
	padding: 0.45rem 0 0;
	border: 0;
	border-top: 1px solid var(--news-border);
}
.official-news__poll legend {
	padding: 0 0.45rem 0 0;
	color: var(--news-gold);
	font-size: 1.05rem;
	font-weight: bold;
}
.official-news__poll p {
	margin: 0.3rem 0;
	font-size: 0.875rem;
	line-height: 1.4;
}
.official-news__poll ul {
	display: grid;
	gap: 0.35rem;
	margin: 0.25rem 0 0;
	padding: 0;
	list-style: none;
}
.official-news__poll li {
	display: grid;
	grid-template-columns: minmax(0, 1fr) min(35%, 7rem);
	align-items: center;
	gap: 0.4rem;
}
.official-news__option,
.official-news__action {
	box-sizing: border-box;
	padding: 0.4rem 0.55rem;
	line-height: 1.3;
	text-align: start;
}
.official-news__votes {
	text-align: end;
	font-size: 0.8125rem;
	font-variant-numeric: tabular-nums;
}
.official-news button {
	min-width: 0;
	min-height: 44px;
	border: 1px solid var(--news-border);
	border-radius: 4px;
	background: var(--news-recess);
	color: var(--news-ink);
	font-family: inherit;
	font-size: 0.9375rem;
	overflow-wrap: anywhere;
	white-space: normal;
}
.official-news button:not(:disabled) {
	cursor: pointer;
}
.official-news button:not(:disabled):hover {
	background: #552a15;
}
.official-news button[aria-pressed='true'] {
	border-color: var(--news-gold);
	box-shadow: inset 3px 0 0 var(--news-gold);
	color: var(--news-gold);
	font-weight: bold;
}
.official-news button:focus-visible {
	outline: 2px solid var(--news-gold);
	outline-offset: 2px;
}
.official-news button:disabled {
	opacity: 0.7;
}
.official-news__action {
	justify-self: center;
}
.official-news > .official-news__action:focus-visible {
	outline-color: var(--news-frame);
}
.official-news__status {
	box-sizing: border-box;
	width: 100%;
	max-width: 518px;
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.45rem 0.75rem;
	margin: 0;
	padding: 0.6rem 0.75rem;
	border: 1px solid var(--news-border);
	background: var(--news-frame);
}
</style>
