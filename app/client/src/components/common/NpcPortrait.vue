<template>
	<div v-if="mode === 'static' && staticUrl && !staticFailed" class="npc-portrait npc-portrait--static">
		<img
			:ref="setImageElement"
			:key="staticUrl"
			:src="staticUrl"
			:class="{ 'npc-portrait__image--loaded': staticLoaded }"
			class="npc-portrait__image"
			width="104"
			height="104"
			alt=""
			decoding="async"
			draggable="false"
			@load="onStaticLoad"
			@error="onStaticError"
		/>
	</div>
	<AnimatedNPC
		v-else-if="mode === 'animated' && !animatedFailed"
		:NPC="gfx ?? undefined"
		:flashvars="flashvars"
		@error="onAnimatedError"
	/>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { buildNpcPortraitUrl, resolveNpcPortraitMode } from '../../utils/npcPortrait.js';
import AnimatedNPC from './AnimatedNPC.vue';

const props = defineProps<{
	gfx?: string | null;
	image?: boolean | null;
	flashvars?: string;
}>();

const mode = computed(() => resolveNpcPortraitMode({ gfx: props.gfx, image: props.image }));
const staticUrl = computed(() => (mode.value === 'static' ? buildNpcPortraitUrl(props.gfx) : null));

const imageElement = ref<HTMLImageElement | null>(null);
const staticLoaded = ref(false);
const staticFailed = ref(false);
const animatedFailed = ref(false);
const imageGenerations = new WeakMap<HTMLImageElement, number>();
let imageGeneration = 0;
let destroyed = false;

function setImageElement(element: unknown) {
	imageElement.value = element instanceof HTMLImageElement ? element : null;
	if (imageElement.value) imageGenerations.set(imageElement.value, imageGeneration);
}

function isCurrentImage(element: HTMLImageElement | null, generation: number | undefined): element is HTMLImageElement {
	return !destroyed && element !== null && element === imageElement.value && generation === imageGeneration;
}

function onStaticLoad(event: Event) {
	const element = event.currentTarget instanceof HTMLImageElement ? event.currentTarget : null;
	if (!isCurrentImage(element, element ? imageGenerations.get(element) : undefined)) return;
	staticLoaded.value = true;
}

function onStaticError(event: Event) {
	const element = event.currentTarget instanceof HTMLImageElement ? event.currentTarget : null;
	if (!isCurrentImage(element, element ? imageGenerations.get(element) : undefined)) return;
	staticFailed.value = true;
}

function onAnimatedError() {
	animatedFailed.value = true;
}

/** An image served from cache can settle before the listeners run: read its final state. */
async function syncCachedImageState(generation = imageGeneration) {
	await nextTick();
	const element = imageElement.value;
	if (!element || generation !== imageGeneration || imageGenerations.get(element) !== generation || !element.complete)
		return;
	if (element.naturalWidth > 0) staticLoaded.value = true;
	else if (element.currentSrc || element.src) staticFailed.value = true;
}

watch(
	() => [mode.value, props.gfx, props.image, staticUrl.value],
	() => {
		imageGeneration++;
		staticLoaded.value = false;
		staticFailed.value = false;
		animatedFailed.value = false;
		void syncCachedImageState(imageGeneration);
	}
);

onMounted(syncCachedImageState);

onBeforeUnmount(() => {
	destroyed = true;
	imageGeneration++;
});
</script>

<style lang="scss" scoped>
.npc-portrait--static {
	position: relative;
	width: 104px;
	height: 104px;
	flex-shrink: 0;
	overflow: hidden;
}

.npc-portrait__image {
	display: block;
	width: 100%;
	height: 100%;
	object-fit: contain;
	visibility: hidden;
	user-select: none;
}

.npc-portrait__image--loaded {
	visibility: visible;
}
</style>
