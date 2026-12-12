<template>
	<section :class="{ 'account-security': mode === 'settings' }">
		<h3>{{ $t('accountIdentity.title') }}</h3>
		<template v-if="mode === 'settings'">
			<form v-if="available" data-testid="verification-request" @submit.prevent="requestVerification">
				<label>
					{{ $t('accountIdentity.email') }}
					<input v-model="email" type="email" autocomplete="email" required />
				</label>
				<label>
					{{ $t('accountIdentity.currentPassword') }}
					<input v-model="password" type="password" autocomplete="current-password" required />
				</label>
				<DZButton type="submit" :disabled="busy">{{ $t('accountIdentity.verifyRequest') }}</DZButton>
			</form>
			<form v-if="available" data-testid="verification-confirm" @submit.prevent="verifyEmail">
				<label>
					{{ $t('accountIdentity.code') }}
					<input v-model.trim="token" autocomplete="off" required />
				</label>
				<DZButton type="submit" :disabled="busy">{{ $t('accountIdentity.verifyConfirm') }}</DZButton>
			</form>
			<DZButton :disabled="busy" @click="logoutAll">{{ $t('accountIdentity.logoutAll') }}</DZButton>
		</template>
		<template v-else>
			<form data-testid="recovery-request" @submit.prevent="requestRecovery">
				<label>
					{{ $t('topBar.authMenu.name') }}
					<input v-model="name" autocomplete="username" required />
				</label>
				<button type="submit" :disabled="busy">{{ $t('accountIdentity.recoveryRequest') }}</button>
			</form>
			<form data-testid="recovery-confirm" @submit.prevent="recover">
				<label>
					{{ $t('accountIdentity.code') }}
					<input v-model.trim="token" autocomplete="off" required />
				</label>
				<label>
					{{ $t('accountIdentity.newPassword') }}
					<input v-model="password" type="password" autocomplete="new-password" minlength="6" required />
				</label>
				<button type="submit" :disabled="busy">{{ $t('accountIdentity.recoveryConfirm') }}</button>
			</form>
		</template>
		<p v-if="message || (mode === 'settings' && verified)" role="status">
			{{ $t(message || 'accountIdentity.verified') }}
		</p>
	</section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import { AccountIdentityService } from '../../services/accountIdentity.service';
import DZButton from '../utils/DZButton.vue';

const props = defineProps<{ mode: 'settings' | 'recovery' }>();
const { locale } = useI18n();
const available = ref(false);
const verified = ref(false);
const busy = ref(false);
const message = ref('');
const email = ref('');
const name = ref('');
const password = ref('');
const token = ref('');

onMounted(async () => {
	if (props.mode === 'settings') {
		try {
			const state = await AccountIdentityService.emailStatus();
			available.value = state.available;
			verified.value = state.verified;
		} catch {
			message.value = 'accountIdentity.failed';
		}
	}
});

async function act(action: () => Promise<unknown>, status: string) {
	if (busy.value) return false;
	busy.value = true;
	message.value = '';
	try {
		await action();
		message.value = status;
		return true;
	} catch {
		message.value = 'accountIdentity.failed';
		return false;
	} finally {
		password.value = '';
		busy.value = false;
	}
}

function requestVerification() {
	return act(
		() => AccountIdentityService.requestVerification(email.value, password.value, locale.value.toUpperCase()),
		'accountIdentity.verificationSent'
	);
}

async function verifyEmail() {
	if (await act(() => AccountIdentityService.verifyEmail(token.value), '')) {
		verified.value = true;
		token.value = '';
	}
}

function requestRecovery() {
	return act(
		() => AccountIdentityService.requestRecovery(name.value, locale.value.toUpperCase()),
		'accountIdentity.recoverySent'
	);
}

async function recover() {
	if (await act(() => AccountIdentityService.recover(token.value, password.value), 'accountIdentity.recovered')) {
		token.value = '';
	}
}

async function logoutAll() {
	if (await act(AccountIdentityService.logoutAll, '')) window.location.assign('/');
}
</script>

<style scoped>
.account-security {
	box-sizing: border-box;
	display: grid;
	gap: 14px;
	padding: clamp(12px, 3vw, 20px);
	border: 1px solid #ad643c;
	background: #f9dfab;
	color: #754329;
}

.account-security h3,
.account-security p {
	margin: 0;
}

.account-security h3 {
	color: #a5512d;
	font-variant: small-caps;
}

.account-security form {
	display: grid;
	gap: 10px;
	padding-bottom: 14px;
	border-bottom: 1px solid #d39a65;
}

.account-security label {
	display: grid;
	gap: 3px;
	min-width: 0;
}

.account-security input {
	box-sizing: border-box;
	width: 100%;
	max-width: 26rem;
	padding: 5px 8px;
	border: 1px solid #ad643c;
	background: #fff1cf;
	color: #60371e;
	font: inherit;
}

.account-security :deep(.button) {
	justify-self: start;
	max-width: 100%;
}
</style>
