<template>
	<aside v-if="displayedHelpers.length" class="tutorial-helpers" aria-live="polite">
		<p v-for="key in displayedHelpers" :key="key">{{ t(key) }}</p>
	</aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import type { TutorialHelperResponse } from '../../services/tutorial.service';
import { dinozStore } from '../../store/dinozStore';
import { sessionStore } from '../../store/sessionStore';
import { useTutorialStore } from '../../store/tutorialStore';
import { checkTutorialHelperCondition } from './tutorialHelperCondition';

const tutorialStore = useTutorialStore();
const dStore = dinozStore();
const sStore = sessionStore();

const route = useRoute();
const { t, te, locale } = useI18n();

const displayedHelpers = ref<string[]>([]);

const objective = computed(() => tutorialStore.currentObjective);

const currentDinoz = computed(() => {
	const dinozId = dStore.getCurrentDinozId;
	if (dinozId === undefined) {
		return undefined;
	}
	return dStore.getDinoz(dinozId);
});

const currentTab = computed<string | null>(() => {
	switch (sStore.getTabDinoz) {
		case 1:
			return 'map';
		case 2:
			return 'inventory';
		case 3:
			return 'details';
		default:
			return null;
	}
});

function normalizePath(value: string): string {
	return value.replace(/^\/+|\/+$/g, '');
}

function escapeRegex(value: string): string {
	return value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function matchesUrl(pattern?: string): boolean {
	if (!pattern) {
		return true;
	}
	const currentPath = normalizePath(route.path);
	const normalizedPattern = normalizePath(pattern);
	const regexPattern = escapeRegex(normalizedPattern)
		.replace(/\*\*/g, '__DOUBLE_STAR__')
		.replace(/\*/g, '[^/]+')
		.replace(/__DOUBLE_STAR__/g, '.*');
	return new RegExp(`^${regexPattern}$`).test(currentPath);
}

function isVisibleElement(element: HTMLElement): boolean {
	const rect = element.getBoundingClientRect();
	const style = window.getComputedStyle(element);
	return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
}

function findTarget(selector: string): HTMLElement | null {
	try {
		const elements = document.querySelectorAll<HTMLElement>(selector);
		for (const element of elements) {
			if (isVisibleElement(element)) {
				return element;
			}
		}
	} catch {
		console.warn(`[tutorial] Invalid helper selector: ${selector}`);
	}
	return null;
}

function canDisplayHelper(helper: TutorialHelperResponse): boolean {
	if (!matchesUrl(helper.url)) {
		return false;
	}
	return checkTutorialHelperCondition(helper.cond, {
		tab: currentTab.value,
		life: currentDinoz.value?.life ?? null
	});
}

function refreshHelpers(): void {
	const currentObjective = objective.value;
	if (!currentObjective || tutorialStore.tutorial?.completed || tutorialStore.hidden) {
		if (displayedHelpers.value.length) displayedHelpers.value = [];
		return;
	}
	const helpers = currentObjective.helpers
		.filter(helper => canDisplayHelper(helper) && findTarget(helper.selector))
		.map(helper => 'tutorial.objectives.' + currentObjective.id + '.helpers.' + helper.id)
		.filter(key => te(key));
	if (
		helpers.length !== displayedHelpers.value.length ||
		helpers.some((key, index) => key !== displayedHelpers.value[index])
	) {
		displayedHelpers.value = helpers;
	}
}

let animationFrame: number | null = null;

function scheduleRefresh(): void {
	if (animationFrame !== null) {
		cancelAnimationFrame(animationFrame);
	}
	animationFrame = requestAnimationFrame(() => {
		animationFrame = null;
		void nextTick(() => {
			refreshHelpers();
		});
	});
}

let observer: MutationObserver | null = null;

watch(
	() => objective.value,
	() => scheduleRefresh(),
	{ deep: true }
);

watch(
	() => route.fullPath,
	() => scheduleRefresh()
);

watch(
	() => sStore.getTabDinoz,
	() => scheduleRefresh()
);

watch(
	() => currentDinoz.value?.life,
	() => scheduleRefresh()
);

watch([locale, () => tutorialStore.hidden], scheduleRefresh);

onMounted(() => {
	scheduleRefresh();
	const root = document.body;
	observer = new MutationObserver(() => {
		scheduleRefresh();
	});
	observer.observe(root, {
		childList: true,
		subtree: true,
		attributes: true
	});
	window.addEventListener('resize', scheduleRefresh);
});

onBeforeUnmount(() => {
	observer?.disconnect();
	if (animationFrame !== null) {
		cancelAnimationFrame(animationFrame);
	}
	window.removeEventListener('resize', scheduleRefresh);
});
</script>

<style scoped>
.tutorial-helpers {
	box-sizing: border-box;
	align-self: center;
	width: min(100% - 12px, 34rem);
	margin-block: 4px 8px;
	padding: 6px 10px;
	border: 1px solid #9f5841;
	border-radius: 5px;
	background: #fff0bd;
	color: #7b321c;
	font-size: 0.875rem;
	line-height: 1.35;
	overflow-wrap: anywhere;
}
.tutorial-helpers p {
	margin: 0;
}
.tutorial-helpers p + p {
	margin-top: 4px;
}
</style>
