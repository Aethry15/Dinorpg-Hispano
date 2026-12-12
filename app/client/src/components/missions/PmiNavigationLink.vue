<template>
	<RouterLink
		v-if="user.id && user.hasReward(Reward.PMI)"
		:to="{ name: 'PmiMissionOverview' }"
		class="pmi-nav"
		:class="`pmi-nav--${placement}`"
		:data-testid="`pmi-nav-${placement}`"
	>
		<img :src="book" alt="" width="23" height="23" />
		<span>{{ t('pmi.navigation') }}</span>
	</RouterLink>
</template>

<script setup lang="ts">
import { Reward } from '@dinorpg/core/models/rewards/rewardList.js';
import { useI18n } from 'vue-i18n';

import book from '../../assets/icons/pmi_mission_book.svg';
import { userStore } from '../../store/userStore.js';

defineProps<{ placement: 'desktop' | 'mobile' }>();
const { t } = useI18n();
const user = userStore();
</script>

<style scoped>
.pmi-nav {
	display: flex;
	align-items: center;
	gap: 0.4rem;
	padding: 0.4rem;
	min-height: 28px;
	color: #fff4c6;
	font-weight: 600;
	line-height: 1.25;
	text-decoration: none;
	overflow-wrap: anywhere;
}
.pmi-nav img {
	flex: none;
}
.pmi-nav--desktop {
	margin-block: 0.25rem;
	background: #8d4327;
	border: 1px solid #633013;
}
.pmi-nav--mobile {
	display: none;
}
.pmi-nav:hover,
.pmi-nav:focus-visible {
	background: #683522;
}
.pmi-nav:focus-visible {
	outline: 2px solid #ffe7b0;
	outline-offset: -3px;
}
@media (max-width: 875px) {
	.pmi-nav--desktop {
		display: none;
	}
	.pmi-nav--mobile {
		display: flex;
		min-height: 44px;
		padding-inline: 1rem;
		background: #2a2e3a;
		border-block: 1px solid #4d5467;
	}
}
</style>
