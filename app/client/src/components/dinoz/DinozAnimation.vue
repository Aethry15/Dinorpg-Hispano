<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/components/dinoz/DinozWithoutFlash.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors on 2026-02-09.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<img v-if="dinoImg" :src="dinoImg" alt="" />
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue';
import { loadAnimations } from '../../utils/animations';

type DinoInstance = {
	toRawImage: (callback: (base64: string) => void, width?: number, height?: number) => void;
	destroy: (options: { children: boolean }) => void;
};

type DinoConstructor = new (options: {
	data: string;
	flip?: boolean;
	damages?: number;
	dark?: boolean;
	scale?: number;
	shadow?: boolean;
	congel?: boolean;
	autoUpdate?: boolean;
}) => DinoInstance;

const props = defineProps<{
	display: string;
	life: number;
	flip?: boolean;
	isFrozen?: boolean;
}>();

const dinoImg = ref('');
const damages = computed(() => (props.life > 0.5 ? 0 : props.life > 0.1 ? 1 : 2));

watch(
	[() => props.display, damages, () => props.flip, () => props.isFrozen],
	async ([display, damage, flip, frozen], previous, onCleanup) => {
		// Keep the previous raster while the same Dinoz's appearance is updated.
		if (display !== previous[0]) dinoImg.value = '';
		if (!display) return;
		let current = true;
		onCleanup(() => {
			current = false;
		});

		const animations = await loadAnimations().catch(() => undefined);
		if (!animations || !current) return;
		const Dino = animations.dino as unknown as DinoConstructor;
		let model: DinoInstance | undefined;
		try {
			model = new Dino({
				data: display,
				flip,
				damages: damage,
				dark: false,
				scale: 1,
				shadow: true,
				congel: frozen,
				autoUpdate: false
			});
			model.toRawImage(
				value => {
					model?.destroy({ children: true });
					if (current && value.startsWith('data:image/')) dinoImg.value = value;
				},
				190,
				165
			);
		} catch {
			model?.destroy({ children: true });
		}
	},
	{ immediate: true }
);
</script>
