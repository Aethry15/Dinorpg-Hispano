<template>
	<TitleHeader class="settings-heading" :title="$t('accountIdentity.settings')" :header="$t('accountIdentity.settings')" />
	<div class="settings-page">
		<RouterLink :to="{ name: 'MyAccount' }" class="button button--normal">
			<span class="content">{{ $t('common.account') }}</span>
		</RouterLink>
		<AccountIdentity mode="settings" />
	</div>
</template>

<script setup lang="ts">
import AccountIdentity from '../components/account/AccountIdentity.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
</script>

<style scoped>
.settings-page {
	display: grid;
	gap: 12px;
}

.settings-page > :deep(.button) {
	justify-self: start;
}

@media (max-width: 874px) {
	.settings-heading {
		margin-block-start: 34px;
	}
}
</style>
