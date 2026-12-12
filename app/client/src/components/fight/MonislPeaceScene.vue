<template>
	<figure class="monisl-peace-scene" :class="{ 'monisl-peace-scene--unavailable': unavailable }">
		<div v-show="!unavailable" ref="container" />
		<p v-if="unavailable" role="status">{{ t('npc.monislPeace.sceneUnavailable') }}</p>
		<p
			class="dialog peace-caption"
			:class="{ 'peace-caption--narration': speaker === 'hindy' }"
			data-peace-bubble
			:data-phase="phaseId"
			:data-speaker="speaker"
			:style="captionPosition"
			aria-live="polite"
		>
			<span data-peace-text>{{ text }}</span>
			<span v-if="speaker !== 'hindy' && !unavailable" class="peace-caption-tail" aria-hidden="true" />
		</p>
	</figure>
</template>

<script setup lang="ts">
import { peaceCast } from '@dinorpg/core/models/dialogs/data/monislPeace.dialog.js';
import type { DialogPhaseResponse } from '@dinorpg/core/models/dialogs/dialogResponse.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import {
	DinoAction,
	EntranceEffect,
	FighterProperty,
	type preFightLoader
} from '@dinorpg/core/models/fight/transpiler.js';
import { placeListv2 } from '@dinorpg/core/models/place/placeListv2.js';
import type { Fight } from '@eternaltwin/dinorpg_animations';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ensureAnimationFonts } from '../../utils/animationFonts.js';
import { loadAnimations } from '../../utils/animations';

const { locale, t } = useI18n();
const props = defineProps<{
	phaseId: string;
	speaker: NonNullable<DialogPhaseResponse['peaceScene']>['speaker'];
	text: string;
}>();
const container = ref<HTMLDivElement>();
const unavailable = ref(false);
let scene: Fight | undefined;

const ruins = placeListv2[PlaceEnum.RUINES_DE_CUSCOUZ];
const sceneWidth = 488;
const sceneHeight = 300;
const columnWidth = 44;
const fieldWidth = sceneWidth - columnWidth * 2;
// The renderer projects depth coordinates onto the screen at half scale.
const leftPositions = [
	{ x: 144, y: 188 },
	{ x: 98, y: 108 },
	{ x: 48, y: 178 },
	{ x: 90, y: 278 }
];
// Leaders are static in the renderer. The crown heights are measured in the 488 × 300 scene.
const speakerAnchors = {
	grotox: { x: columnWidth + leftPositions[0]!.x, y: 143 },
	antraxov: { x: sceneWidth - columnWidth - leftPositions[0]!.x, y: 144 }
};
const captionPosition = computed(() => {
	if (props.speaker === 'hindy') return;
	const anchor = speakerAnchors[props.speaker];
	return {
		'--peace-x': `${(anchor.x / sceneWidth) * 100}%`,
		'--peace-y': `${(anchor.y / sceneHeight) * 100}%`
	};
});

onMounted(async () => {
	const [animations] = await Promise.all([loadAnimations().catch(() => undefined), ensureAnimationFonts()]);
	if (!container.value) return;
	const history: NonNullable<preFightLoader['history']> = [{ action: DinoAction.DISPLAY }];
	for (const [team, models] of peaceCast.entries()) {
		for (const [index, gfx] of models.entries()) {
			const { x, y } = leftPositions[index]!;
			history.push({
				action: DinoAction.ADD,
				fighter: {
					fid: team * models.length + index,
					name: t(`npc.monislPeace.cast.${gfx}`),
					side: team === 0,
					gfx,
					dino: false,
					props: [FighterProperty.Static],
					entrance: EntranceEffect.STAND,
					scale: 1,
					life: 1,
					maxLife: 1,
					x: team === 0 ? x : fieldWidth - x,
					y
				}
			});
		}
	}
	try {
		if (!animations) throw new Error('The animation package could not be loaded');
		scene = new animations.Fight({
			bg: ruins.background,
			top: ruins.top ?? 120,
			bottom: ruins.bottom ?? 0,
			ground: ruins.ground ?? 0,
			history,
			lang: locale.value.toLowerCase(),
			settings: false
		});
		const display = scene.getDisplay();
		display.setAttribute('aria-hidden', 'true');
		container.value.appendChild(display);
	} catch {
		scene?.destroy();
		scene = undefined;
		unavailable.value = true;
	}
});

onBeforeUnmount(() => scene?.destroy());
</script>

<style scoped>
.monisl-peace-scene {
	position: relative;
	width: min(100%, 488px);
	margin: 0 auto 0.75rem;
	text-align: center;
	container-type: inline-size;
}

.monisl-peace-scene :deep(canvas) {
	display: block;
	width: 100%;
	height: auto;
}

.peace-caption {
	--tail-height: clamp(4px, 1.8cqi, 9px);
	position: absolute;
	inset-block-start: calc(var(--peace-y) - var(--tail-height));
	inset-inline-start: var(--peace-x);
	transform: translate(-50%, -100%);
	width: max-content;
	max-width: 65%;
	margin: 0;
	padding: 0.35em 0.65em;
	border: 1px solid #443421;
	border-radius: 0.45em;
	background: #fffdf7;
	color: #23190d;
	box-shadow: 0 1px 3px #0006;
	font:
		clamp(0.5625rem, 3cqi, 0.8125rem) / 1.28 Verdana,
		sans-serif;
	overflow-wrap: anywhere;
	white-space: pre-line;
}

.peace-caption-tail {
	position: absolute;
	left: calc(50% - var(--tail-height));
	top: 100%;
	width: calc(var(--tail-height) * 2);
	height: var(--tail-height);
	background: #443421;
	clip-path: polygon(0 0, 100% 0, 50% 100%);
}

.peace-caption-tail::after {
	content: '';
	position: absolute;
	inset: -1px 2px 2px;
	background: #fffdf7;
	clip-path: inherit;
}

.peace-caption--narration {
	inset-block-start: 7%;
	inset-inline-start: 50%;
	transform: translateX(-50%);
	max-width: 82%;
}

.monisl-peace-scene--unavailable .peace-caption {
	position: static;
	transform: none;
	margin-inline: auto;
	max-width: 100%;
}
</style>
