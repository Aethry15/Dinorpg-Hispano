<template>
	<TitleHeader :title="pageTitle" />
	<section class="pmi-page" :aria-busy="loading" aria-labelledby="pmi-heading">
		<h1 id="pmi-heading" ref="heading" tabindex="-1">{{ pageTitle }}</h1>
		<RouterLink
			v-if="isDetail && mayRead"
			class="return-link"
			data-testid="pmi-return"
			:to="{ name: 'PmiMissionOverview' }"
		>
			{{ t('pmi.back') }}
		</RouterLink>
		<p v-if="!mayRead" class="message" data-testid="pmi-unavailable">{{ t('pmi.notOwned') }}</p>
		<p v-else-if="loading" class="message" role="status">{{ t('pmi.loading') }}</p>
		<p v-else-if="!data" class="message" role="alert" data-testid="pmi-unavailable">{{ t('pmi.unavailable') }}</p>

		<div v-else-if="!isDetail" data-testid="pmi-overview">
			<p class="account-count">
				{{
					t('pmi.accountCount', { completed: n(data.overview.counts.completed), total: n(data.overview.counts.total) })
				}}
			</p>
			<p v-if="!data.overview.dinoz.length" class="message">{{ t('pmi.noDinoz') }}</p>
			<ul v-else class="dinoz-list">
				<li v-for="dinoz in data.overview.dinoz" :key="dinoz.id" class="dinoz-entry" data-testid="pmi-dinoz-row">
					<PmiDinozThumbnail :display="dinoz.display" :frozen="dinoz.frozen" />
					<div class="dinoz-info">
						<h2>{{ dinoz.name }}</h2>
						<span v-if="dinoz.frozen" class="frozen">{{ t('pmi.frozen') }}</span>
						<p class="dinoz-count">{{ missionCount(dinoz.counts.completed, dinoz.counts.total) }}</p>
					</div>
					<div class="actions">
						<RouterLink
							class="action-link"
							data-testid="pmi-dinoz-detail"
							:to="{ name: 'PmiMissionDetail', params: { id: dinoz.id } }"
							:aria-label="t('pmi.detailLink', { dinoz: dinoz.name })"
						>
							{{ t('pmi.detail') }}
						</RouterLink>
						<RouterLink
							class="action-link secondary"
							data-testid="pmi-dinoz-profile"
							:to="{ name: 'DinozPage', params: { id: dinoz.id } }"
							:aria-label="t('pmi.profileLink', { dinoz: dinoz.name })"
						>
							{{ t('pmi.view') }}
						</RouterLink>
					</div>
				</li>
			</ul>
		</div>

		<div v-else-if="selected" data-testid="pmi-detail">
			<div class="dinoz-entry">
				<PmiDinozThumbnail :display="selected.display" :frozen="selected.frozen" />
				<div class="dinoz-info">
					<span v-if="selected.frozen" class="frozen">{{ t('pmi.frozen') }}</span>
					<p class="dinoz-count">{{ missionCount(selected.counts.completed, selected.counts.total) }}</p>
				</div>
				<div class="actions">
					<RouterLink
						class="action-link secondary"
						data-testid="pmi-dinoz-profile"
						:to="{ name: 'DinozPage', params: { id: selected.id } }"
						:aria-label="t('pmi.profileLink', { dinoz: selected.name })"
					>
						{{ t('pmi.view') }}
					</RouterLink>
				</div>
			</div>
			<p v-if="!data.groups.length" class="message">{{ t('pmi.empty') }}</p>
			<section v-for="group in data.groups" :key="group.group" class="mission-group">
				<header>
					<h2>{{ textFor(group.npcNameKey, 'pmi.unknownNpc') }}</h2>
					<p class="dinoz-count">{{ groupMissionCount(group) }}</p>
					<p v-if="placeKey(group.placeId)" class="place">{{ textFor(placeKey(group.placeId), 'pmi.unknownPlace') }}</p>
				</header>
				<ul class="mission-list">
					<li v-for="mission in group.missions" :key="mission.key" class="mission">
						<div class="mission-summary">
							<strong>{{ textFor(mission.nameKey, 'pmi.unknownMission') }}</strong>
							<span class="status" :class="{ completed: mission.status === 'COMPLETED' }">
								{{ t('pmi.status.' + mission.status) }}
							</span>
							<span v-if="mission.status === 'IN_PROGRESS'">{{ t('pmi.step', { step: mission.currentStep }) }}</span>
						</div>
						<PmiMissionRewards
							v-if="mission.status === 'COMPLETED' && mission.rewards"
							:mission-name="textFor(mission.nameKey, 'pmi.unknownMission')"
							:rewards="mission.rewards"
						/>
					</li>
				</ul>
			</section>
		</div>
	</section>
</template>

<script setup lang="ts">
import { Language } from '@dinorpg/core/models/config/language.js';
import type { PmiMissionAccountOverview, PmiMissionGroup } from '@dinorpg/core/models/missions/missionResponse.js';
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';

import PmiDinozThumbnail from '../components/missions/PmiDinozThumbnail.vue';
import PmiMissionRewards from '../components/missions/PmiMissionRewards.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
import { placeList } from '../constants/place.js';
import { MissionService } from '../services/mission.service.js';
import { userStore } from '../store/userStore.js';

const { t, te, n } = useI18n();
const user = userStore();
const route = useRoute();
const places = new Map(placeList.map(place => [place.placeId, `place.name.${place.name}`]));
const heading = ref<HTMLHeadingElement>();
const mayRead = computed(() => Boolean(user.id && user.hasReward(Reward.PMI)));
const isDetail = computed(() => route.name === 'PmiMissionDetail');
const detailId = computed(() => {
	const value = route.params.id;
	if (!isDetail.value || typeof value !== 'string' || !/^\d+$/.test(value)) return null;
	const id = Number(value);
	return Number.isSafeInteger(id) && id > 0 ? id : null;
});
const context = computed(() => {
	if (!mayRead.value || (isDetail.value && detailId.value === null)) return null;
	return `${user.id}:${detailId.value ?? 'overview'}`;
});

const result = shallowRef<{ context: string; overview: PmiMissionAccountOverview; groups: PmiMissionGroup[] }>();
const failed = ref<string>();
const data = computed(() => (result.value?.context === context.value ? result.value : undefined));
const loading = computed(() => context.value !== null && !data.value && failed.value !== context.value);
const selected = computed(() => data.value?.overview.dinoz.find(dinoz => dinoz.id === detailId.value));
const pageTitle = computed(() =>
	selected.value ? t('pmi.detailTitle', { dinoz: selected.value.name }) : t('pmi.title')
);

watch(
	context,
	async (key, _previous, onCleanup) => {
		result.value = undefined;
		failed.value = undefined;
		if (!key) return;
		const id = detailId.value;
		const request = new AbortController();
		onCleanup(() => request.abort());
		const current = () => !request.signal.aborted && key === context.value;
		try {
			const overview = await MissionService.getPmiAccountOverview(request.signal);
			if (!current()) return;
			if (id !== null && !overview.dinoz.some(dinoz => dinoz.id === id)) {
				failed.value = key;
				return;
			}
			const groups = id === null ? [] : await MissionService.getPmiOverview(id, request.signal);
			if (current()) result.value = { context: key, overview, groups };
		} catch {
			if (current()) failed.value = key;
		}
	},
	{ immediate: true }
);

watch(
	() => route.fullPath,
	async () => {
		await nextTick();
		heading.value?.focus({ preventScroll: true });
	}
);

function placeKey(id: number) {
	return places.get(id) ?? '';
}

function textFor(key: string, fallback: string) {
	return te(key) || te(key, Language.ES) ? t(key) : t(fallback);
}

function missionCount(completed: number, total: number) {
	return t('pmi.dinozCount', { completed: n(completed), total: n(total) });
}

function groupMissionCount(group: PmiMissionGroup) {
	return missionCount(group.missions.filter(mission => mission.status === 'COMPLETED').length, group.missions.length);
}
</script>

<style scoped>
.pmi-page {
	box-sizing: border-box;
	width: 95%;
	max-width: 39rem;
	align-self: center;
	margin-block: 0.4rem 1rem;
	overflow-wrap: anywhere;
	color: #512d19;
}
.pmi-page h1,
.account-count {
	margin: 0;
	padding: 0.45rem 0.7rem;
	border: 1px solid #61712b;
	background: #dce9a7;
	color: #344316;
}
.pmi-page h1 {
	font-size: clamp(1.2rem, 4vw, 1.65rem);
}
.account-count {
	border-top: 0;
	font-weight: 700;
}
.message {
	margin-block: 0.7rem;
	padding: 0.6rem;
	background: #fff0c6;
	border: 1px solid #b78145;
}
.dinoz-list,
.mission-list {
	margin: 0;
	padding: 0;
	list-style: none;
}
.dinoz-entry {
	display: grid;
	grid-template-columns: auto minmax(0, 1fr) auto;
	align-items: center;
	gap: 0.45rem 0.6rem;
	padding: 0.5rem 0.65rem;
	border: 1px solid #b78145;
	background: #fff0c6;
}
.dinoz-entry + .dinoz-entry {
	border-top: 0;
}
.dinoz-info h2 {
	margin: 0 0 0.2rem;
	font-size: 1.05rem;
}
.dinoz-count {
	margin: 0.25rem 0 0;
}
.frozen {
	display: inline-block;
	padding: 0.1rem 0.3rem;
	background: #daedf1;
	color: #254859;
}
.actions,
.mission-summary {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 0.4rem;
}
.action-link,
.return-link {
	box-sizing: border-box;
	display: inline-grid;
	place-items: center;
	min-height: 44px;
	padding: 0.3rem 0.55rem;
	border: 1px solid #784328;
	background: #8d4327;
	color: #fff5d2;
	font-weight: bold;
	text-decoration: none;
}
.action-link:hover,
.return-link:hover {
	background: #69341f;
}
.action-link:focus-visible,
.return-link:focus-visible,
.pmi-page h1:focus-visible {
	outline: 2px solid #512d19;
	outline-offset: 2px;
}
.secondary {
	background: #fff0c6;
	color: #683522;
}
.secondary:hover {
	background: #f5d699;
}
.return-link {
	margin-block: 0.5rem;
}
.mission-group {
	margin-block-start: 0.75rem;
	border: 1px solid #a16a38;
	background: #fff0c6;
}
.mission-group header {
	padding: 0.4rem 0.65rem;
	border-bottom: 1px solid #a16a38;
	background: #dce9a7;
	color: #344316;
}
.mission-group h2 {
	margin: 0;
	font-size: 1.05rem;
}
.place {
	margin: 0.15rem 0 0;
}
.mission {
	padding: 0.45rem 0.65rem;
}
.mission + .mission {
	border-top: 1px solid #c89860;
}
.status {
	font-size: 0.87rem;
	padding: 0.1rem 0.3rem;
	background: #f5d699;
}
.completed {
	background: #dce9a7;
	color: #344316;
}
@media (max-width: 500px) {
	.dinoz-entry {
		grid-template-columns: auto minmax(0, 1fr);
	}
	.dinoz-entry .actions {
		grid-column: 2;
	}
}
</style>
