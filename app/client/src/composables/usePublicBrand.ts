import type { PublicBrandVariant } from '@dinorpg/core/models/game/publicGameConfig.js';
import { onMounted, onUnmounted, ref } from 'vue';

import { brandLogos } from '../config/brandAssets';
import { API_BASE } from '../utils/http';

const refreshInterval = 60_000;
const requestTimeout = 5_000;

export function usePublicBrand() {
	const variant = ref<PublicBrandVariant>();
	let pending: AbortController | undefined;
	let interval: number;

	async function refresh() {
		if (pending || document.hidden) return;
		const request = new AbortController();
		pending = request;
		const timeout = window.setTimeout(() => request.abort(), requestTimeout);
		try {
			const response = await fetch(`${API_BASE}/brand`, {
				cache: 'no-store',
				credentials: 'omit',
				signal: request.signal
			});
			const value: unknown = response.ok ? await response.json() : undefined;
			if (request.signal.aborted) return;
			const selected = value && typeof value === 'object' && 'variant' in value ? value.variant : undefined;
			variant.value =
				typeof selected === 'string' && Object.hasOwn(brandLogos, selected)
					? (selected as PublicBrandVariant)
					: 'classic';
		} catch {
			if (pending === request) variant.value = 'classic';
		} finally {
			window.clearTimeout(timeout);
			if (pending === request) pending = undefined;
		}
	}

	onMounted(() => {
		void refresh();
		document.addEventListener('visibilitychange', refresh);
		window.addEventListener('focus', refresh);
		interval = window.setInterval(refresh, refreshInterval);
	});

	onUnmounted(() => {
		pending?.abort();
		pending = undefined;
		document.removeEventListener('visibilitychange', refresh);
		window.removeEventListener('focus', refresh);
		window.clearInterval(interval);
	});

	return variant;
}
