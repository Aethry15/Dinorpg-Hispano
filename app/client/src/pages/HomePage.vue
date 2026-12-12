<template>
	<TitleHeader :title="$t('pageTitle.default')" />
	<div class="homepage">
		<div class="homepage-container">
			<!-- The banner with what is drawn on it; its white bottom is cut just below the fight. -->
			<div class="homepage-art">
				<img class="homepage-banner" :src="homeBackground" alt="" width="1536" height="1024" />
				<!-- Before the logo in the document, so the Pteroz fly behind it. -->
				<PterozFlock />
				<div class="homepage-brand">
					<BrandLogo />
				</div>
				<p class="homepage-slogan">{{ $t('brand.slogan') }}</p>
			</div>
			<div class="homepage-content">
				<!-- Signing in and registering live in the top bar, so this row only links to public pages. -->
				<nav class="homepage-menu">
					<DZButton href="/news">{{ $t('homepage.news') }}</DZButton>
					<DZButton href="/ranking/player/1">{{ $t('homepage.ranking') }}</DZButton>
					<DZButton href="/help">
						<span class="homepage-guide">
							<img :src="guideIcon" alt="" width="16" height="16" />
							<span>{{ $t('homepage.help') }}</span>
						</span>
					</DZButton>
				</nav>
				<figure class="homepage-arena">
					<div class="homepage-stage">
						<Suspense v-if="stage">
							<FightAnimation
								:key="stageKey"
								:fight="stage.fight"
								:settings="false"
								@animationEnded="queueNextFight"
								@animationFailed="stopFights"
							/>
							<template #fallback> <Loading /> </template>
						</Suspense>
						<Loading v-else />
					</div>
					<figcaption class="homepage-versus">
						<template v-if="stage?.monster">
							<strong>{{ $t('homepage.fight.versus', { dinoz: stage.dinoz, monster: stage.monster }) }}</strong>
							<span>{{ $t(`place.name.${stage.place}`) }}</span>
						</template>
					</figcaption>
				</figure>
			</div>
		</div>
	</div>
</template>

<script lang="ts">
import { defineAsyncComponent, defineComponent } from 'vue';

import homeBackground from '../assets/brand/home-background.webp';
import guideIcon from '../assets/icons/small_question.webp';
import BrandLogo from '../components/common/BrandLogo.vue';
import PterozFlock from '../components/common/PterozFlock.vue';
import DZButton from '../components/utils/DZButton.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
import type { ShowcaseFight } from '../fight/showcaseFight';

// Random fights play one after another, straight away: no welcome scene to start by hand.
const PAUSE_BETWEEN_FIGHTS = 1800;

export default defineComponent({
	name: 'HomePage',
	components: {
		BrandLogo,
		DZButton,
		PterozFlock,
		TitleHeader,
		FightAnimation: defineAsyncComponent(() => import('../components/fight/FightAnimation.vue'))
	},
	setup() {
		return { guideIcon, homeBackground };
	},
	data() {
		return {
			stage: null as ShowcaseFight | null,
			stageNumber: 0,
			nextFight: undefined as number | undefined
		};
	},
	computed: {
		stageKey(): string {
			return `${this.$i18n.locale}-${this.stageNumber}`;
		}
	},
	watch: {
		// Fighter and place names are translated, so the current fight starts over in the new language.
		'$i18n.locale'() {
			void this.showFight();
		}
	},
	beforeUnmount() {
		window.clearTimeout(this.nextFight);
	},
	mounted() {
		void this.showFight();
		const sessionExpired = sessionStorage.getItem('sessionExpired');
		if (sessionExpired) {
			sessionStorage.removeItem('sessionExpired');
			this.$toast.open({
				message: this.$t('toast.Session_expired'),
				type: 'error'
			});
		}
	},
	methods: {
		async showFight() {
			window.clearTimeout(this.nextFight);
			let stage: ShowcaseFight;
			try {
				const { createShowcaseFight } = await import('../fight/showcaseFight');
				stage = createShowcaseFight((key, data) => (data ? this.$t(key, data) : this.$t(key)));
			} catch {
				return;
			}
			this.stage = stage;
			this.stageNumber++;
		},
		queueNextFight() {
			this.nextFight = window.setTimeout(() => void this.showFight(), PAUSE_BETWEEN_FIGHTS);
		},
		stopFights() {
			window.clearTimeout(this.nextFight);
		}

	}
});
</script>

<style lang="scss" scoped>
.homepage {
	position: relative;
	min-width: 100%;
	background: #fff;
	&-container {
		position: relative;
		width: 100%;
		max-width: 1920px;
		margin: 0 auto;
	}
	&-banner {
		width: 100%;
		height: auto;
		display: block;
	}
	&-brand {
		position: absolute;
		left: 50%;
		top: 0;
		width: 67.057292%;
		transform: translateX(-45.529954%);
		pointer-events: none;
	}
	&-slogan {
		position: absolute;
		inset-block-start: 26.7%;
		inset-inline-start: 50%;
		inline-size: max-content;
		max-inline-size: calc(100% - 2rem);
		display: flex;
		align-items: center;
		gap: clamp(0.4rem, 1.1vw, 0.85rem);
		margin: 0;
		transform: translateX(-50%);
		color: #60260f;
		font-family: Georgia, 'Times New Roman', serif;
		font-size: clamp(0.75rem, 1.85vw, 1.75rem);
		font-style: italic;
		font-weight: 700;
		line-height: 1.12;
		letter-spacing: 0.025em;
		text-align: center;
		text-shadow:
			0 1px #ffe6a1,
			0 0 0.55em #ffe8a5;
		pointer-events: none;
		&::before,
		&::after {
			content: '';
			inline-size: clamp(0.6rem, 3.5vw, 3.25rem);
			block-size: 1px;
			flex: none;
			background: linear-gradient(90deg, transparent, #a5571d);
		}
		&::after {
			transform: scaleX(-1);
		}
	}
	/*
	 * The art (banner, Pteroz, logo, slogan) and the content share the one cell of the container's
	 * grid. The banner is 1536 x 1024, so its height is 2/3 of its width: a bottom margin of -66.67 %
	 * (of the width) keeps the art out of the cell's height, which then ends just below the fight, and
	 * the container cuts the banner's white bottom there. On narrow screens the fight already goes past
	 * the banner, so nothing is cut. A top margin of 68 % x 2/3 starts the content at 68 % of the banner.
	 */
	&-container {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		overflow: hidden;
		overflow: clip;
	}
	&-art,
	&-content {
		grid-area: 1 / 1;
	}
	&-art {
		position: relative;
		align-self: start;
		margin-bottom: -66.666667%;
	}
	&-content {
		position: relative;
		align-self: start;
		margin-top: 45.333333%;
		/* Room for the arena's shadow and some white before the footer */
		padding-bottom: 40px;
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 30px;
	}
	&-menu {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 12px;
		padding: 0 12px;
	}
	&-guide {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		img {
			flex: none;
			object-fit: contain;
		}
	}
	&-lastNews {
		background-color: #000;
		margin-bottom: 10px;
		padding: auto;
		color: #fff;
		max-width: 490px;
	}
	&-arena {
		width: min(488px, calc(100% - 24px));
		margin: 0;
	}
	/* Holds the room of the 488 x 300 fight scene, so nothing moves when the animation arrives. */
	&-stage {
		aspect-ratio: 488 / 300;
		display: grid;
		place-items: center;
		overflow: hidden;
		border-radius: 6px;
		background: #f1dca6;
		box-shadow:
			0 0 0 1px #a5571d,
			0 12px 28px rgb(73 36 9 / 35%);
		:deep(canvas) {
			display: block;
		}
	}
	&-versus {
		min-height: 2.6em;
		margin-top: 10px;
		display: flex;
		flex-direction: column;
		align-items: center;
		color: #60260f;
		font-variant: small-caps;
		line-height: 1.3;
		text-align: center;
		text-shadow: 0 1px #ffe6a1;
		strong {
			font-size: 11pt;
		}
		span {
			font-size: 9pt;
			font-style: italic;
		}
	}
}
/* Narrow screens: the logo steps down, clear of the guest actions that lie on top of the banner. */
@media (max-width: 559px) {
	.homepage-brand {
		top: 24px;
	}
	.homepage-slogan {
		inset-block-start: calc(26.7% + 24px);
	}
}
/* Wide screens: the banner is tall enough for the buttons and the arena to sit on its beach. */
@media (min-width: 1100px) {
	.homepage-content {
		/* Starts at half the banner's height: 50 % x 2/3 of the width. */
		margin-top: 33.333333%;
		gap: 16px;
	}
}
</style>
