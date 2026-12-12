<!--
  Pteroz crossing the sky of the home banner. Each one is drawn once by the animation package,
  as the frames of its "fly" animation, and then moved with CSS only: no canvas stays alive.
  Purely decorative, so it is hidden from assistive technology and ignores the pointer.
-->
<template>
	<div v-if="flyers.length" class="flock" aria-hidden="true">
		<div v-for="flyer in flyers" :key="flyer.id" class="lane" :style="flyer.lane">
			<div class="pteroz" :style="flyer.body">
				<div class="frames" :style="{ '--frames': flyer.frames.length }">
					<img v-for="(frame, index) in flyer.frames" :key="index" :src="frame" alt="" />
				</div>
			</div>
		</div>
	</div>
</template>

<script setup lang="ts">
import { raceList } from '@dinorpg/core/models/dinoz/raceList.js';
import { RaceEnum } from '@dinorpg/core/models/enums/Race.js';
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { loadAnimations } from '../../utils/animations';

interface Flight {
	/** Height of the lane, as a share of the sky. */
	top: string;
	/** Width of the Pteroz, as a share of the banner width: smaller ones read as farther away. */
	size: string;
	/** Seconds to cross the banner. */
	crossing: number;
	/** Share of the crossing already flown when the page opens. */
	progress: number;
	/** Where the Pteroz rests when the visitor asked for reduced motion. */
	rest: string;
}

interface Flyer {
	id: number;
	frames: readonly string[];
	lane: Record<string, string>;
	body: Record<string, string>;
}

const FLIGHTS: readonly Flight[] = [
	// Under the logo, across the open sky and the hills.
	{ top: '50%', size: '8.8%', crossing: 44, progress: 0.12, rest: '12%' },
	// High up: it shows on both sides of the logo and passes behind it.
	{ top: '3%', size: '6.4%', crossing: 58, progress: 0.66, rest: '86%' },
	{ top: '27%', size: '4.6%', crossing: 74, progress: 0.9, rest: '6%' }
];
// The small Dinoz is drawn at twice its size, so it stays sharp on wide screens. The frame
// leaves room for the wings at full span: the sprite is anchored at its feet, below the centre.
const SPRITE_SCALE = 2;
const FRAME_SIZE = 160;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const flyers = ref<Flyer[]>([]);
let mounted = true;

/** Same recipe as a Dinoz from the shop: race letters, eleven random traits, no special palette. */
function randomPteroz(): string {
	let code = raceList[RaceEnum.PTEROZ].swfLetter;
	for (let trait = 0; trait < 11; trait++) code += BASE62[Math.floor(Math.random() * BASE62.length)];
	return `${code}000`;
}

onMounted(async () => {
	const animations = await loadAnimations().catch(() => undefined);
	if (!animations) return;
	FLIGHTS.forEach((flight, id) => {
		try {
			const pteroz = new animations.sdino({
				data: randomPteroz(),
				scale: SPRITE_SCALE,
				flip: true,
				shadow: false,
				autoUpdate: false
			});
			pteroz.playAnim('fly');
			pteroz.toRawAnimation(
				(frames: readonly string[]) => {
					pteroz.destroy({ children: true });
					if (!mounted || !frames.length) return;
					flyers.value.push({
						id,
						frames,
						lane: {
							top: flight.top,
							'--rest': flight.rest,
							'--crossing': `${flight.crossing}s`,
							'--flown': `${-flight.crossing * flight.progress}s`
						},
						body: { width: flight.size, animationDelay: `${-id * 1.3}s` }
					});
				},
				FRAME_SIZE,
				FRAME_SIZE
			);
		} catch {
			// A Pteroz that cannot be drawn is simply missing from the sky.
		}
	});
});

onBeforeUnmount(() => {
	mounted = false;
});
</script>

<style lang="scss" scoped>
@keyframes appear {
	from {
		opacity: 0;
	}
}
@keyframes cross {
	from {
		transform: translateX(-8%);
	}
	to {
		transform: translateX(104%);
	}
}
@keyframes bob {
	from {
		transform: translateY(-9%);
	}
	to {
		transform: translateY(9%);
	}
}
@keyframes flap {
	to {
		transform: translateX(-100%);
	}
}
.flock {
	position: absolute;
	inset: 0 0 auto;
	height: 42%;
	overflow: hidden;
	pointer-events: none;
}
.lane {
	position: absolute;
	left: 0;
	width: 100%;
	height: 0;
	animation:
		cross var(--crossing) linear var(--flown) infinite,
		appear 1.5s ease-out;
}
.pteroz {
	aspect-ratio: 1;
	overflow: hidden;
	animation: bob 3.4s ease-in-out infinite alternate;
}
.frames {
	display: flex;
	width: calc(var(--frames) * 100%);
	animation: flap calc(var(--frames) * 1s / 24) steps(var(--frames)) infinite;
	img {
		display: block;
		width: calc(100% / var(--frames));
	}
}
@media (prefers-reduced-motion: reduce) {
	.lane {
		animation: none;
		transform: translateX(var(--rest));
	}
	.pteroz,
	.frames {
		animation: none;
	}
}
</style>
