<template>
	<span ref="frame" class="thumbnail" data-testid="pmi-thumbnail" aria-hidden="true">
		<DinozAnimation v-if="visible" :display="display" :life="1" :is-frozen="frozen" />
	</span>
</template>

<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue';

const DinozAnimation = defineAsyncComponent(() => import('../dinoz/DinozAnimation.vue'));
defineProps<{ display: string; frozen: boolean }>();
const frame = ref<HTMLElement>();
const visible = ref(false);
let observer: IntersectionObserver | undefined;

onMounted(() => {
	if (!frame.value || typeof IntersectionObserver === 'undefined') {
		visible.value = true;
		return;
	}
	observer = new IntersectionObserver(entries => {
		if (entries.some(entry => entry.isIntersecting)) {
			visible.value = true;
			observer?.disconnect();
		}
	});
	observer.observe(frame.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<style scoped>
.thumbnail {
	display: grid;
	place-items: center;
	width: 64px;
	height: 56px;
	flex: none;
}
.thumbnail :deep(img) {
	display: block;
	width: 100%;
	height: 100%;
	object-fit: contain;
}
</style>
