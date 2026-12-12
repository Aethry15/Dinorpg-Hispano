<template>
	<TitleHeader :title="$t('fight.receipt.title')" :header="$t('fight.receipt.title')" />
	<div class="content">
		<form class="fight-receipt-form" @submit.prevent="recover">
			<label for="fight-receipt-reference">{{ $t('fight.receipt.reference') }}</label>
			<input
				id="fight-receipt-reference"
				v-model.trim="input"
				type="text"
				maxlength="100"
				autocomplete="off"
				:disabled="busy"
			/>
			<DZButton type="submit" :disabled="busy">{{ $t('fight.receipt.open') }}</DZButton>
		</form>
		<p v-if="review" role="alert" data-testid="fight-receipt-review">
			{{ $t('fight.playerRecovery.receiptReview') }}
		</p>
		<FightBounce v-if="confirmed" :dinoz-id="confirmed.dinozId" :fight="confirmed.result" />
	</div>
</template>

<script setup lang="ts">
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import axios from 'axios';
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import FightBounce from '../components/fight/FightBounce.vue';
import DZButton from '../components/utils/DZButton.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
import { userStore } from '../store/userStore.js';
import {
	fightReceiptCode,
	fightReceiptHash,
	parseFightReceiptReference,
	readFightReceipt
} from '../utils/fightReceiptRecovery.js';

const route = useRoute();
const router = useRouter();
const account = userStore();
const input = ref('');
const busy = ref(false);
const review = ref(false);
const confirmed = ref<{ dinozId: number; result: FightResult }>();

watch(
	() => [account.id, route.hash] as const,
	() => {
		const reference = parseFightReceiptReference(route.hash);
		input.value = reference ? fightReceiptCode(reference) : '';
		confirmed.value = undefined;
		review.value = !reference;
	},
	{ immediate: true }
);

watch(
	() => account.id,
	(owner, previousOwner) => {
		if (!previousOwner || owner === previousOwner) return;
		input.value = '';
		confirmed.value = undefined;
		review.value = true;
		if (route.name === 'FightReceiptPage' && route.hash) void router.replace({ name: 'FightReceiptPage' });
	}
);

async function recover() {
	if (busy.value) return;
	const owner = account.id;
	const reference = parseFightReceiptReference(input.value);
	confirmed.value = undefined;
	review.value = !owner || !reference;
	if (!owner || !reference) return;
	busy.value = true;
	try {
		const hash = fightReceiptHash(reference);
		if (route.hash !== hash) await router.replace({ name: 'FightReceiptPage', hash });
		if (account.id !== owner || route.name !== 'FightReceiptPage' || route.hash !== hash) return;
		const result = await readFightReceipt(reference);
		if (account.id !== owner || route.name !== 'FightReceiptPage' || route.hash !== hash) return;
		if (result) confirmed.value = { dinozId: reference.dinozId, result };
		else review.value = true;
	} catch (error) {
		if (account.id !== owner || route.name !== 'FightReceiptPage') return;
		// An authentication failure is already handled by the shared HTTP interceptor.
		review.value = !axios.isAxiosError(error) || error.response?.status !== 401;
	} finally {
		busy.value = false;
	}
}
</script>

<style scoped>
.fight-receipt-form {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 0.75rem;
}
</style>
