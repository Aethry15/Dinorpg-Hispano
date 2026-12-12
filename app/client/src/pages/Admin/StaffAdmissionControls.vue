<template>
	<section v-if="snapshot" class="admission-controls">
		<h2>{{ t('betaAdmission.staffTitle') }}</h2>
		<p>
			{{ t(snapshot.open ? 'betaAdmission.open' : 'betaAdmission.closed') }}
		</p>
		<p v-if="snapshot.capacity !== null">{{ t('betaAdmission.seats', snapshot) }}</p>
		<p v-if="status" role="status">{{ t(status) }}</p>
		<form @submit.prevent="propose">
			<label
				>{{ t('betaAdmission.change') }}
				<select v-model="kind">
					<option value="configure">{{ t('betaAdmission.configure') }}</option>
					<option value="historical">{{ t('betaAdmission.historical') }}</option>
					<option value="founderGem">{{ t('betaAdmission.founderGem') }}</option>
				</select>
			</label>
			<template v-if="kind === 'configure'">
				<label><input v-model="open" type="checkbox" /> {{ t('betaAdmission.open') }}</label>
				<label
					>{{ t('betaAdmission.capacity') }}<input v-model.number="capacity" type="number" min="1" required
				/></label>
				<label
					>{{ t('betaAdmission.documents') }}
					<select v-model="documentSetId" :required="open">
						<option v-for="doc in snapshot.documents" :key="doc.id" :value="doc.id">
							{{ doc.termsVersion }} · {{ doc.privacyVersion }} · {{ doc.betaVersion }}
						</option>
					</select>
				</label>
			</template>
			<label v-else>
				{{ t(kind === 'founderGem' ? 'betaAdmission.founderGemId' : 'betaAdmission.historicalId') }}
				<input v-model.trim="userId" required />
			</label>
			<label>{{ t('staffQa.caseId') }}<input v-model.trim="caseId" required /></label>
			<label>{{ t('betaAdmission.reason') }}<input v-model.trim="reason" maxlength="500" required /></label>
			<button type="submit" :disabled="busy">{{ t('betaAdmission.propose') }}</button>
		</form>
		<form @submit.prevent="prepare">
			<label>{{ t('staffQa.operation') }}<input v-model.trim="operationId" required /></label>
			<label
				>{{ t('staffQa.phase') }}
				<select v-model="phase">
					<option value="APPROVE">{{ t('staffQa.approve') }}</option>
					<option value="EXECUTE">{{ t('staffQa.execute') }}</option>
				</select>
			</label>
			<button type="submit" :disabled="busy">{{ t('staffQa.prepare') }}</button>
		</form>
		<form v-if="proof" @submit.prevent="verify">
			<label
				>{{ t('staffQa.freshCode')
				}}<input v-model.trim="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required
			/></label>
			<button type="submit" :disabled="busy">{{ t('staffQa.confirm') }}</button>
			<button v-if="proof.verified" type="button" :disabled="busy" @click="apply">{{ t('staffQa.apply') }}</button>
		</form>
	</section>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const props = defineProps<{ request: <T>(path: string, body?: Record<string, unknown>) => Promise<T> }>();
type Snapshot = {
	open: boolean;
	capacity: number | null;
	revision: number;
	documentSetId: string | null;
	admitted: number;
	available: number;
	documents: { id: string; termsVersion: string; privacyVersion: string; betaVersion: string }[];
};
const snapshot = ref<Snapshot>();
const status = ref('');
const busy = ref(false);
const kind = ref<'configure' | 'historical' | 'founderGem'>('configure');
const open = ref(false);
const capacity = ref<number>();
const documentSetId = ref('');
const userId = ref('');
const caseId = ref('');
const reason = ref('');
const operationId = ref('');
const phase = ref<'APPROVE' | 'EXECUTE'>('APPROVE');
const proof = ref<{ handle: string; verified: boolean }>();
const code = ref('');
let idempotencyKey = crypto.randomUUID();

watch([kind, open, capacity, documentSetId, userId, operationId, phase], () => {
	proof.value = undefined;
});
watch([kind, open, capacity, documentSetId, userId, caseId, reason], () => {
	idempotencyKey = crypto.randomUUID();
});

async function load() {
	const current = await props.request<Snapshot>('/admission');
	snapshot.value = current;
	open.value = current.open;
	capacity.value = current.capacity ?? undefined;
	documentSetId.value = current.documentSetId ?? current.documents[0]?.id ?? '';
}

function change() {
	const revision = snapshot.value?.revision;
	return kind.value === 'configure'
		? {
				kind: kind.value,
				revision,
				open: open.value,
				capacity: capacity.value,
				documentSetId: documentSetId.value || null
			}
		: { kind: kind.value, revision, userId: userId.value };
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
		code.value = '';
		busy.value = false;
	}
}

function propose() {
	return run(async () => {
		const result = await props.request<{ id: string }>('/admission/propose', {
			caseId: caseId.value,
			reason: reason.value,
			idempotencyKey,
			change: change()
		});
		operationId.value = result.id;
	});
}

function path(action: string) {
	return '/admission/' + encodeURIComponent(operationId.value) + '/' + action;
}

function prepare() {
	return run(async () => {
		const result = await props.request<{ handle: string }>(path('challenge'), { phase: phase.value, change: change() });
		proof.value = { handle: result.handle, verified: false };
	});
}

function verify() {
	return run(async () => {
		const current = proof.value;
		if (!current) return;
		await props.request(path('verify'), {
			handle: current.handle,
			phase: phase.value,
			change: change(),
			code: code.value
		});
		if (current === proof.value) current.verified = true;
	});
}

function apply() {
	return run(async () => {
		const current = proof.value;
		if (!current?.verified) return;
		await props.request(path('apply'), { handle: current.handle, phase: phase.value, change: change() });
		proof.value = undefined;
		status.value = 'staffQa.applied';
		await load();
	});
}

onMounted(() => void load().catch(() => {}));
</script>

<style scoped>
.admission-controls form,
.admission-controls label {
	display: grid;
	gap: 0.5rem;
	margin-block: 0.6rem;
}
</style>
