<template>
	<span class="brand-logo" role="img" aria-label="DinoLegado" :data-variant="variant" data-testid="brand-wordmark">
		<img class="wordmark" :src="brandLogos[variant]" alt="" width="2170" height="725" draggable="false" />
		<img class="brand-gem" :src="gem" alt="" width="237" height="275" draggable="false" />
	</span>
</template>

<script setup lang="ts">
import type { PublicBrandVariant } from '@dinorpg/core/models/game/publicGameConfig.js';

import gem from '../../assets/brand/gem.webp';
import { brandLogos } from '../../config/brandAssets';

withDefaults(defineProps<{ variant?: PublicBrandVariant }>(), { variant: 'classic' });
</script>

<style scoped>
.brand-logo {
	position: relative;
	display: block;
	width: 100%;
	aspect-ratio: 2170 / 725;
	pointer-events: none;
}
.brand-logo img {
	display: block;
	height: auto;
}
.wordmark {
	width: 100%;
}
.brand-gem {
	position: absolute;
	/* Master gem coordinates (870, 206), 237 pixels wide on the verified R7 canvas. */
	left: 40.092166%;
	top: 28.413793%;
	width: 10.921659%;
}
</style>
