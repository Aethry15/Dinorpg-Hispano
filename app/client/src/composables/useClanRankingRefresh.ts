import { onMounted, onUnmounted, ref } from 'vue';

export function useClanRankingRefresh() {
	const refreshTick = ref(0);
	let interval: number;
	let request = 0;
	let pending = false;

	function refresh() {
		if (!document.hidden && !pending) refreshTick.value++;
	}

	// A slow response must never replace the results for a newer page or edition.
	async function loadRanking<T>(fetchPage: () => Promise<T>): Promise<T | undefined> {
		const id = ++request;
		pending = true;
		try {
			const result = await fetchPage();
			if (id === request) return result;
		} catch (error) {
			if (id === request) throw error;
		} finally {
			if (id === request) pending = false;
		}
	}

	onMounted(() => {
		document.addEventListener('visibilitychange', refresh);
		window.addEventListener('focus', refresh);
		interval = window.setInterval(refresh, 30_000);
	});
	onUnmounted(() => {
		request++;
		document.removeEventListener('visibilitychange', refresh);
		window.removeEventListener('focus', refresh);
		window.clearInterval(interval);
	});
	return { refreshTick, loadRanking };
}
