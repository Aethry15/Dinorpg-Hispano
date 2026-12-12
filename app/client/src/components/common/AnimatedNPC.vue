<template>
	<div ref="container" class="swf" />
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{
	NPC?: string;
	flashvars?: string;
}>();

const emit = defineEmits<{
	/** The portrait could not be shown (Ruffle missing or SWF load failure). */
	error: [reason: 'ruffle-unavailable' | 'load-failed'];
}>();

const container = ref<HTMLDivElement | null>(null);

const RUFFLE_POLL_INTERVAL_MS = 100;
const RUFFLE_MAX_WAIT_MS = 5_000;

let player: any = null;
let loadToken = 0;
let destroyed = false;
let cancelAvailabilityWait: (() => void) | null = null;

function getNpcSwfUrl(npc?: string): string | null {
	if (!npc) return null;

	return `/swf/${npc}.swf`;
}

function parseFlashvars(source?: string): Record<string, string> {
	if (!source) return {};

	const params = new URLSearchParams(source);
	return Object.fromEntries(params.entries());
}

function destroyPlayer() {
	if (player) {
		try {
			player.remove();
		} catch {
			//
		}
		player = null;
	}
}

function getRuffle(): any | null {
	const rufflePlayer = (window as any).RufflePlayer;
	if (typeof rufflePlayer?.newest !== 'function') return null;
	return rufflePlayer.newest() ?? null;
}

function cancelPendingAvailabilityWait() {
	const cancel = cancelAvailabilityWait;
	cancelAvailabilityWait = null;
	cancel?.();
}

/** Wait briefly for the async script in index.html; cancellation resolves without emitting an error. */
function waitForRuffle(currentToken: number): Promise<any | null | undefined> {
	const deadline = Date.now() + RUFFLE_MAX_WAIT_MS;
	return new Promise(resolve => {
		const finish = (value: any | null | undefined) => {
			cancelPendingAvailabilityWait();
			resolve(value);
		};

		const poll = () => {
			if (destroyed || currentToken !== loadToken) {
				finish(undefined);
				return;
			}

			const Ruffle = getRuffle();
			if (Ruffle) {
				finish(Ruffle);
				return;
			}

			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				finish(null);
				return;
			}

			let timer: ReturnType<typeof setTimeout>;
			let settled = false;
			const cancel = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (cancelAvailabilityWait === cancel) cancelAvailabilityWait = null;
				resolve(undefined);
			};
			timer = setTimeout(
				() => {
					if (settled) return;
					settled = true;
					if (cancelAvailabilityWait === cancel) cancelAvailabilityWait = null;
					poll();
				},
				Math.min(RUFFLE_POLL_INTERVAL_MS, remaining)
			);
			cancelAvailabilityWait = cancel;
		};

		poll();
	});
}

async function mountPlayer() {
	cancelPendingAvailabilityWait();
	const currentToken = ++loadToken;
	const swfUrl = getNpcSwfUrl(props.NPC);

	if (!container.value || !swfUrl || destroyed) return;

	await nextTick();

	if (!container.value || destroyed || currentToken !== loadToken) return;

	container.value.innerHTML = '';

	const Ruffle = await waitForRuffle(currentToken);
	if (Ruffle === undefined || destroyed || currentToken !== loadToken) return;
	if (!Ruffle) {
		console.error('Ruffle is not available');
		emit('error', 'ruffle-unavailable');
		return;
	}

	const localPlayer = Ruffle.createPlayer();
	player = localPlayer;

	localPlayer.style.width = '100%';
	localPlayer.style.height = '100%';
	localPlayer.style.display = 'block';

	container.value.appendChild(localPlayer);

	try {
		/*console.log('Loading NPC SWF:', {
			npc: props.NPC,
			swfUrl,
			flashvars: props.flashvars ?? ''
		});*/

		await localPlayer.load({
			url: swfUrl,
			parameters: parseFlashvars(props.flashvars)
		});

		if (destroyed || currentToken !== loadToken || player !== localPlayer) {
			try {
				localPlayer.remove();
			} catch {
				//
			}
		}
	} catch (error) {
		if (!destroyed && currentToken === loadToken) {
			console.error('Failed to load SWF', {
				swfUrl,
				error
			});
			emit('error', 'load-failed');
		}
	}
}

async function reloadPlayer() {
	cancelPendingAvailabilityWait();
	destroyPlayer();
	await mountPlayer();
}

onMounted(mountPlayer);

watch(() => [props.NPC, props.flashvars], reloadPlayer);

onBeforeUnmount(() => {
	destroyed = true;
	loadToken++;
	cancelPendingAvailabilityWait();
	destroyPlayer();
});
</script>

<style lang="scss" scoped>
.swf {
	position: relative;
	width: 100px;
	height: 100px;
	border: 1px solid #ffe044;
	background-color: #9a4029;
	padding: 1px;
	overflow: hidden;
}
</style>
