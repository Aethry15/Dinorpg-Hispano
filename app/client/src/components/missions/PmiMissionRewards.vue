<template>
	<details class="reward-details" data-testid="pmi-rewards">
		<summary :aria-label="t('pmi.rewards.label', { mission: missionName })">{{ t('pmi.rewards.title') }}</summary>
		<div class="reward-record">
			<h4>{{ t('pmi.rewards.nominal') }}</h4>
			<ul v-if="rewards.nominal.length">
				<li v-for="(reward, index) in rewards.nominal" :key="index">{{ rewardText(reward) }}</li>
			</ul>
			<p v-else>{{ t('pmi.rewards.emptyCatalog') }}</p>
			<h4>{{ t('pmi.rewards.received') }}</h4>
			<p v-if="rewards.received === null">{{ t('pmi.rewards.unverified') }}</p>
			<ul v-else-if="rewards.received.length">
				<li v-for="(reward, index) in rewards.received" :key="index">{{ rewardText(reward) }}</li>
			</ul>
			<p v-else>{{ t('pmi.rewards.emptyReceipt') }}</p>
		</div>
	</details>
</template>

<script setup lang="ts">
import { Language } from '@dinorpg/core/models/config/language.js';
import { itemList } from '@dinorpg/core/models/items/itemList.js';
import type { PmiMissionReward, PmiMissionRewards } from '@dinorpg/core/models/missions/missionResponse.js';
import { useI18n } from 'vue-i18n';

import { statusList } from '../../constants/status.js';

defineProps<{ missionName: string; rewards: PmiMissionRewards }>();
const { t, te, n } = useI18n();

function catalogName(...keys: string[]) {
	const key = keys.find(key => te(key)) ?? keys.find(key => te(key, Language.ES));
	return key ? t(key) : t('pmi.rewards.unknown');
}

function itemName(itemKey: string) {
	const item = Object.values(itemList).find(entry => entry.name === itemKey || String(entry.itemId) === itemKey);
	const key = item?.name ?? itemKey;
	return catalogName(`item.name.${key}`, `items.name.${key}`);
}

function rewardText(reward: PmiMissionReward): string {
	switch (reward.type) {
		case 'XP':
			return t('pmi.rewards.xp', { value: n(reward.value) });
		case 'GOLD':
			return t('pmi.rewards.gold', { value: n(reward.value) });
		case 'ITEM':
			return t('pmi.rewards.quantity', { quantity: n(reward.quantity), name: itemName(reward.itemKey) });
		case 'INGREDIENT':
			return t('pmi.rewards.quantity', {
				quantity: n(reward.quantity),
				name: catalogName(`ingredient.name.${reward.ingredientKey}`, `ingredients.name.${reward.ingredientKey}`)
			});
		case 'COLLECTION':
			return catalogName(`rewards.name.${reward.collectionKey}`, `collections.name.${reward.collectionKey}`);
		case 'EFFECT':
		case 'REMOVE_EFFECT': {
			const statusId = statusList.id[reward.effectKey] ?? Number(reward.effectKey);
			const label = Number.isInteger(statusId) ? catalogName(`status.name.${statusId}`) : t('pmi.rewards.unknown');
			return t(reward.type === 'EFFECT' ? 'pmi.rewards.effect' : 'pmi.rewards.removedEffect', { name: label });
		}
	}
}
</script>

<style scoped>
.reward-details {
	width: 100%;
	max-width: 36rem;
	margin-block-start: 0.25rem;
	color: #502b19;
}
summary {
	width: fit-content;
	font-weight: bold;
	line-height: 1.4;
	padding: 0.3rem 0.2rem;
	cursor: pointer;
}
summary:focus-visible {
	outline: 2px solid #683522;
	outline-offset: 1px;
}
.reward-record {
	overflow-wrap: anywhere;
	padding: 0.55rem 0.75rem;
	background: #f5d699;
	border: 1px solid #ae743b;
}
.reward-record h4 {
	margin: 0.35rem 0 0.15rem;
}
.reward-record p,
.reward-record ul {
	margin: 0 0 0.35rem;
}
.reward-record ul {
	padding-inline-start: 1.3rem;
}
</style>
