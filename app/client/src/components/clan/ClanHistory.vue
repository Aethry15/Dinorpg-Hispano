<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/components/clans/ClanHistory.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors on 2026-06-13.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<section class="wrapper" :aria-label="t('clan.tabs.history')" :aria-busy="loading">
		<p v-if="loading" role="status">{{ t('common.loading') }}</p>
		<div v-else-if="failed" role="alert">
			<p>{{ t('clan.history.loadError') }}</p>
			<button type="button" @click="loadHistory(requestedPage)">{{ t('clan.history.retry') }}</button>
		</div>
		<p v-else-if="!history.length">{{ t('clan.history.empty') }}</p>
		<template v-else>
			<article v-for="evt in history" :key="evt.kind + ':' + evt.id" class="history-container">
				<div class="history-header">
					<img :src="getImgURL('icons', 'small_edit')" alt="" />
					<template v-if="evt.kind === 'member'">
						<DZUser
							v-if="evt.authorId && evt.author"
							:user="{ id: evt.authorId, name: evt.author.name }"
							:leader="evt.author.leaderOf?.id === clanId"
							:full-name="true"
						/>
						<strong v-else>{{ memberName(evt) }}</strong>
					</template>
					<strong v-else>{{ t(evt.kind === 'fight' ? 'clan.history.war.attack' : 'clan.history.war.result') }}</strong>
					<time :datetime="new Date(evt.date).toISOString()" class="date"
						>{{ dateFormat.format(new Date(evt.date)) }} UTC</time
					>
				</div>
				<div class="message">
					<p v-if="evt.kind === 'member'">{{ memberMessage(evt) }}</p>
					<template v-else>
						<p>{{ evt.leftClan }} — {{ evt.rightClan }}</p>
						<template v-if="evt.kind === 'fight'">
							<p>
								{{ t('clan.history.war.matchup', { attacker: evt.attacker, defender: evt.defender }) }}
								({{ t(evt.attackerWon ? 'clanBattle.attackerWon' : 'clanBattle.defenderHeld') }})
							</p>
							<p>{{ t('clan.history.war.details', { count: evt.fighters, x: evt.x + 1, y: evt.y + 1 }) }}</p>
							<ul v-if="evt.losses.length" class="losses">
								<li v-for="(loss, index) in evt.losses" :key="loss.id + ':' + index">
									<strong>{{ loss.name || t('clan.history.war.unknownDino') }}</strong>
									({{ loss.side === 'left' ? evt.leftClan : evt.rightClan }}) ·
									{{ t('clan.history.war.lifeLost', { life: loss.lost }) }}
									<span v-if="loss.dead">· {{ t('clan.history.war.defeated') }}</span>
								</li>
							</ul>
							<p v-else>{{ t('clan.history.war.noLossesRecorded') }}</p>
						</template>
						<p v-else>{{ t('clan.history.war.score', { left: evt.leftScore, right: evt.rightScore }) }}</p>
						<RouterLink :to="{ name: 'ClanBattle', params: { id: evt.battleId } }">
							{{ t('clan.history.war.openBoard') }}
						</RouterLink>
					</template>
				</div>
			</article>
			<div v-if="maxPage > 1" class="switch-page-container">
				<button
					type="button"
					:disabled="page <= 1"
					:aria-label="t('clan.history.previous')"
					@click="loadHistory(page - 1)"
				>
					<img :src="getImgURL('icons', 'left')" alt="" />
				</button>
				<p>{{ t('common.page') }} {{ page }} / {{ maxPage }}</p>
				<button
					type="button"
					:disabled="page >= maxPage"
					:aria-label="t('clan.history.next')"
					@click="loadHistory(page + 1)"
				>
					<img :src="getImgURL('icons', 'right')" alt="" />
				</button>
			</div>
		</template>
	</section>
</template>

<script setup lang="ts">
import {
	CLAN_HISTORY_PAGE_SIZE,
	type ClanHistory,
	type ClanHistoryEntry
} from '@dinorpg/core/models/clan/clanHistory.js';
import { ClanHistoryType } from '@dinorpg/core/models/enums/ClanHistoryType.js';
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';

import { ClanService } from '../../services/clan.service.js';
import { getImgURL } from '../../utils/getImgURL.js';
import DZUser from '../utils/DZUser.vue';

const route = useRoute();
const { t, te, locale } = useI18n();
const clanId = computed(() => Number(route.params.id));
const dateFormat = computed(
	() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
);
const history = ref<ClanHistoryEntry[]>([]);
const page = ref(1);
const requestedPage = ref(1);
const maxPage = ref(1);
const loading = ref(true);
const failed = ref(false);
let requestId = 0;

function memberName(evt: ClanHistory) {
	if (evt.author?.name) return evt.author.name;
	if (
		evt.type === ClanHistoryType.CLAN_CREATED ||
		evt.type === ClanHistoryType.PLAYER_JOIN ||
		evt.type === ClanHistoryType.PLAYER_LEAVE
	) {
		return evt.authorMessage || t('clan.history.unknownPlayer');
	}
	return t('clan.history.system');
}

function memberMessage(evt: ClanHistory) {
	const key = 'clan.history.type.' + evt.type;
	return te(key) ? t(key, { msg: evt.authorMessage }) : evt.authorMessage;
}

async function loadHistory(targetPage: number) {
	const current = ++requestId;
	loading.value = true;
	failed.value = false;
	requestedPage.value = targetPage;
	try {
		const result = await ClanService.getClanHistory(clanId.value, targetPage);
		if (current !== requestId) return;
		maxPage.value = Math.max(1, Math.ceil(result.count / CLAN_HISTORY_PAGE_SIZE));
		if (targetPage > maxPage.value) {
			await loadHistory(maxPage.value);
			return;
		}
		history.value = result.history;
		page.value = targetPage;
	} catch {
		if (current === requestId) failed.value = true;
	} finally {
		if (current === requestId) loading.value = false;
	}
}

watch(
	clanId,
	id => {
		history.value = [];
		if (Number.isSafeInteger(id) && id > 0) void loadHistory(1);
	},
	{ immediate: true }
);
onUnmounted(() => {
	requestId++;
});
</script>

<style lang="scss" scoped>
.wrapper {
	display: grid;
	gap: 8px;
	margin: 15px;
	padding: 8px 0;
}
.history-container {
	background-color: #fbd7a2;
	border-radius: 5px;
	padding: 8px;
}
.history-header {
	display: flex;
	flex-wrap: wrap;
	gap: 4px 8px;
	align-items: center;
	.date {
		background-color: #bc683c;
		padding: 2px 8px;
		border-radius: 16px;
		color: #fff8ed;
		font-size: 12px;
	}
}
.message {
	font-size: 14px;
	color: #813d22;
	p {
		margin: 4px 0;
	}
}
.losses {
	margin: 4px 0;
	padding-inline-start: 20px;
}
.switch-page-container {
	display: flex;
	justify-content: center;
	align-items: center;
	gap: 12px;
	button {
		background: none;
		border: 0;
		cursor: pointer;
		&:disabled {
			opacity: 0.4;
			cursor: default;
		}
		img {
			display: block;
			width: 20px;
			height: 20px;
		}
	}
}
</style>
