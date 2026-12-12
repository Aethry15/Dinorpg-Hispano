<template>
	<TitleHeader :title="t('common.legalNotices')" :header="t('common.legalNotices')" />
	<div class="policies">
		<p v-if="state === 'loading'" role="status">{{ t('common.loading') }}</p>
		<p v-else-if="state === 'unavailable'" role="status">{{ t('betaAdmission.unavailable') }}</p>
		<template v-else-if="docs">
			<section>
				<h3>{{ t('betaAdmission.terms') }} · {{ docs.termsVersion }}</h3>
				<p>{{ docs.terms }}</p>
			</section>
			<section>
				<h3>{{ t('betaAdmission.privacy') }} · {{ docs.privacyVersion }}</h3>
				<p>{{ docs.privacy }}</p>
			</section>
			<section>
				<h3>{{ docs.betaVersion }}</h3>
				<p>{{ docs.beta }}</p>
			</section>
		</template>
		<p>
			{{ t('betaAdmission.deletionContact') }}
			<a href="mailto:privacidad@dinolegado.com">privacidad@dinolegado.com</a>
		</p>
	</div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import TitleHeader from '../components/utils/TitleHeader.vue';

type Policies = {
	termsVersion: string;
	privacyVersion: string;
	betaVersion: string;
	terms: string;
	privacy: string;
	beta: string;
};

const { t, locale } = useI18n();
const docs = ref<Policies>();
const state = ref<'loading' | 'ready' | 'unavailable'>('loading');

watch(locale, async (language, _, onCleanup) => {
	const ctl = new AbortController();
	onCleanup(() => ctl.abort());
	state.value = 'loading';
	try {
		const result = await fetch('/api/admission/policies?language=' + encodeURIComponent(language.toUpperCase()), {
			cache: 'no-store', signal: ctl.signal
		});
		if (!result.ok) throw new Error('Policies unavailable');
		const data: Policies = await result.json();
		if (!ctl.signal.aborted) {
			docs.value = data;
			state.value = 'ready';
		}
	} catch {
		if (!ctl.signal.aborted) state.value = 'unavailable';
	}
}, { immediate: true });
</script>

<style scoped>
.policies {
	margin: 1rem;
	max-width: 95%;
}

.policies p {
	white-space: pre-line;
	line-height: 1.5;
}
</style>
