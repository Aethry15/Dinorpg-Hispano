<template>
	<main class="staff-access">
		<h1>{{ t('staffQa.title') }}</h1>
		<p v-if="!available">{{ t('staffQa.unavailable') }}</p>
		<template v-else>
			<p v-if="status" role="status">{{ t(status) }}</p>
			<template v-if="!role">
				<div class="staff-actions">
					<button type="button" @click="switchMode('login')">{{ t('staffQa.login') }}</button>
					<button type="button" @click="switchMode('enrollment')">{{ t('staffQa.enrol') }}</button>
					<button type="button" @click="switchMode('recovery')">{{ t('staffQa.recover') }}</button>
				</div>
				<form v-if="stage === 'credentials'" @submit.prevent="submitCredentials">
					<label>{{ t('staffQa.name') }}<input v-model="name" autocomplete="username" required /></label>
					<label
						>{{ t('staffQa.password')
						}}<input v-model="password" type="password" autocomplete="current-password" required
					/></label>
					<label v-if="mode === 'login'"
						>{{ t('staffQa.totp')
						}}<input v-model="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required
					/></label>
					<label v-if="mode === 'enrollment'"
						>{{ t('staffQa.authorization') }}<input v-model="authority" type="password" autocomplete="off" required
					/></label>
					<button :disabled="busy" type="submit">{{ t('staffQa.continue') }}</button>
				</form>
				<form v-if="stage === 'recovery'" @submit.prevent="submitRecovery">
					<label
						>{{ t('staffQa.recoveryCode') }}<input v-model="code" type="password" autocomplete="off" required
					/></label>
					<button :disabled="busy" type="submit">{{ t('staffQa.continue') }}</button>
				</form>
				<form v-if="stage === 'factor'" @submit.prevent="confirmFactor">
					<p>{{ t('staffQa.addKey') }}</p>
					<output data-testid="staff-setup-key">{{ setupKey }}</output>
					<label
						>{{ t('staffQa.totp')
						}}<input v-model="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required
					/></label>
					<button :disabled="busy" type="submit">{{ t('staffQa.confirm') }}</button>
				</form>
				<section v-if="stage === 'codes'">
					<p>{{ t('staffQa.keepCodes') }}</p>
					<ul>
						<li v-for="(value, index) in recoveryCodes" :key="index">{{ value }}</li>
					</ul>
					<button type="button" @click="switchMode('login')">{{ t('staffQa.login') }}</button>
				</section>
			</template>
			<template v-else>
				<div class="staff-actions">
					<button type="button" :disabled="busy" @click="logout(false)">{{ t('staffQa.logout') }}</button>
					<button type="button" :disabled="busy" @click="logout(true)">{{ t('staffQa.logoutAll') }}</button>
				</div>
				<form @submit.prevent="readCase">
					<label>{{ t('staffQa.caseId') }}<input v-model="caseId" required /></label>
					<button :disabled="busy" type="submit">{{ t('staffQa.readCase') }}</button>
					<button :disabled="busy || !caseId" type="button" @click="propose">{{ t('staffQa.propose') }}</button>
				</form>
				<p v-if="caseView">{{ caseView.state }} · {{ caseView.revision }}</p>
				<form @submit.prevent="prepare">
					<label>{{ t('staffQa.operation') }}<input v-model="operationId" required /></label>
					<label
						>{{ t('staffQa.phase') }}
						<select v-model="phase">
							<option value="APPROVE">{{ t('staffQa.approve') }}</option>
							<option value="EXECUTE">{{ t('staffQa.execute') }}</option>
						</select>
					</label>
					<button :disabled="busy" type="submit">{{ t('staffQa.prepare') }}</button>
				</form>
				<form v-if="proof" @submit.prevent="verify">
					<label
						>{{ t('staffQa.freshCode')
						}}<input v-model="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required
					/></label>
					<button :disabled="busy" type="submit">{{ t('staffQa.confirm') }}</button>
					<button v-if="proof.verified" :disabled="busy" type="button" @click="apply">{{ t('staffQa.apply') }}</button>
				</form>
				<StaffAdmissionControls :request="staffRequest" />
			</template>
		</template>
	</main>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import StaffAdmissionControls from './StaffAdmissionControls.vue';

const { t } = useI18n();
const available = ref(false);
const busy = ref(false);
const status = ref('');
const role = ref('');
const mode = ref<'login' | 'enrollment' | 'recovery'>('login');
const stage = ref<'credentials' | 'recovery' | 'factor' | 'codes'>('credentials');
const name = ref('');
const password = ref('');
const code = ref('');
const authority = ref('');
const setupKey = ref('');
const recoveryCodes = ref<string[]>([]);
const caseId = ref('');
const operationId = ref('');
const phase = ref<'APPROVE' | 'EXECUTE'>('APPROVE');
const caseView = ref<{ state: string; revision: number }>();
const proof = ref<{ handle: string; verified: boolean }>();
watch([operationId, phase], () => {
	proof.value = undefined;
});

async function staffRequest<T>(path: string, body?: Record<string, unknown>): Promise<T> {
	const response = await fetch('/api/staff' + path, {
		method: body ? 'POST' : 'GET',
		credentials: 'same-origin',
		cache: 'no-store',
		headers: body ? { 'Content-Type': 'application/json' } : undefined,
		body: body ? JSON.stringify(body) : undefined
	});
	if (!response.ok) throw new Error('staffDenied');
	return response.status === 204 ? (undefined as T) : response.json();
}

async function run(action: () => Promise<void>) {
	if (busy.value) return;
	busy.value = true;
	status.value = '';
	try {
		await action();
	} catch {
		status.value = 'staffQa.denied';
	} finally {
		password.value = '';
		authority.value = '';
		code.value = '';
		busy.value = false;
	}
}

function switchMode(next: typeof mode.value) {
	mode.value = next;
	stage.value = 'credentials';
	status.value = '';
	password.value = '';
	code.value = '';
	authority.value = '';
	setupKey.value = '';
	recoveryCodes.value = [];
}

async function loadFactor() {
	const { uri } = await staffRequest<{ uri: string }>('/enrollment/factor', {});
	setupKey.value = new URL(uri).searchParams.get('secret') ?? '';
	stage.value = 'factor';
}

function submitCredentials() {
	return run(async () => {
		const input = { login: name.value, password: password.value };
		if (mode.value === 'login') {
			await staffRequest('/login', { ...input, code: code.value });
			role.value = (await staffRequest<{ role: string }>('/me')).role;
		} else if (mode.value === 'enrollment') {
			await staffRequest('/enrollment/start', { ...input, authority: authority.value });
			await loadFactor();
		} else {
			await staffRequest('/recovery/start', input);
			stage.value = 'recovery';
		}
	});
}

function submitRecovery() {
	return run(async () => {
		await staffRequest('/recovery/confirm', { code: code.value });
		await loadFactor();
	});
}

function confirmFactor() {
	return run(async () => {
		const result = await staffRequest<{ codes: string[] }>('/enrollment/confirm', { code: code.value });
		recoveryCodes.value = result.codes;
		setupKey.value = '';
		stage.value = 'codes';
	});
}

function logout(all: boolean) {
	return run(async () => {
		await staffRequest(all ? '/logout-all' : '/logout', {});
		role.value = '';
		caseView.value = undefined;
		proof.value = undefined;
		switchMode('login');
	});
}

function readCase() {
	return run(async () => {
		caseView.value = undefined;
		caseView.value = await staffRequest('/cases/' + encodeURIComponent(caseId.value));
	});
}

function propose() {
	return run(async () => {
		const result = await staffRequest<{ id: string }>('/cases/' + encodeURIComponent(caseId.value) + '/review', {
			idempotencyKey: crypto.randomUUID()
		});
		operationId.value = result.id;
	});
}

function operationPath(action: string) {
	return '/operations/' + encodeURIComponent(operationId.value) + '/' + action;
}

function prepare() {
	return run(async () => {
		proof.value = undefined;
		const { handle } = await staffRequest<{ handle: string }>(operationPath('challenge'), { phase: phase.value });
		proof.value = { handle, verified: false };
	});
}

function verify() {
	return run(async () => {
		const current = proof.value;
		if (!current) return;
		await staffRequest(operationPath('verify'), { phase: phase.value, handle: current.handle, code: code.value });
		if (proof.value === current) current.verified = true;
	});
}

function apply() {
	return run(async () => {
		const current = proof.value;
		if (!current?.verified) return;
		await staffRequest(operationPath('apply'), { phase: phase.value, handle: current.handle });
		proof.value = undefined;
		status.value = 'staffQa.applied';
	});
}

onMounted(async () => {
	try {
		await staffRequest('/availability');
		available.value = true;
	} catch {
		return;
	}
	try {
		role.value = (await staffRequest<{ role: string }>('/me')).role;
	} catch {
		role.value = '';
	}
});
</script>

<style scoped>
.staff-access {
	max-width: 36rem;
	margin: 1.5rem auto;
	padding: 1rem;
}
.staff-access form,
.staff-access label {
	display: grid;
	gap: 0.5rem;
	margin-block: 0.6rem;
}
.staff-actions {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
}
.staff-access output {
	overflow-wrap: anywhere;
}
</style>
