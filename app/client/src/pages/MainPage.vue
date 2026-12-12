<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/pages/MainPage.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors from 2025-11-21 through 2026-03-22.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<div class="mainpage" :style="themeStyle">
		<div class="mainpage-header">
			<RouterLink
				:to="home.to"
				class="linkHome"
				:aria-label="$t(home.label)"
				data-testid="brand-home-link"
			>
				<BrandLogo v-if="brandVariant" class="header-logo" :variant="brandVariant" aria-hidden="true" />
			</RouterLink>
			<LeftPanel v-if="showLeftPanel" />
			<div class="mainpage-center">
				<RightPanel class="mainpage-compactNav" compact />
				<template v-if="showTutorial">
					<TutorialObjective />
					<TutorialHelpers />
				</template>
				<RouterView />
			</div>
			<div class="mainpage-right">
				<RightPanel />
			</div>
		</div>
		<div class="mainpage-footer"></div>
	</div>
</template>

<script lang="ts">
import type { StyleValue } from 'vue';
import { defineComponent } from 'vue';

import BrandLogo from '../components/common/BrandLogo.vue';
import LeftPanel from '../components/common/LeftPanel.vue';
import RightPanel from '../components/common/RightPanel.vue';
import TutorialObjective from '../components/common/TutorialObjective.vue';
import TutorialHelpers from '../components/tutorial/TutorialHelpers.vue';
import { usePublicBrand } from '../composables/usePublicBrand';
import { DEFAULT_GAME_THEME } from '../config/gameTheme.config';
import { userStore } from '../store/userStore';

export default defineComponent({
	name: 'MainPage',
	components: {
		BrandLogo,
		LeftPanel,
		RightPanel,
		TutorialObjective,
		TutorialHelpers
	},
	setup() {
		return { brandVariant: usePublicBrand() };
	},
	computed: {
		// The logo always leads to where one starts: the account's main page, or the home page for a guest.
		home(): { to: { name: string }; label: string } {
			return userStore().isLogged
				? { to: { name: 'NewsPage' }, label: 'brand.newsLink' }
				: { to: { name: 'HomePage' }, label: 'brand.homeLink' };
		},
		// The tutorial's objective box stays out of the clan's pages and boards.
		showTutorial(): boolean {
			return userStore().isLogged && !this.$route.path.startsWith('/clan');
		},
		showLeftPanel(): boolean {
			const user = userStore();
			const hide = this.$route.matched.some(r => r.meta.showLeftPanel === false);
			return user.isLogged ? true : !hide;
		},
		themeStyle(): StyleValue {
			const { sky, header, core, footer } = DEFAULT_GAME_THEME;
			return {
				'--main-bg-sky': `url("${sky}")`,
				'--main-bg-header': `url("${header}")`,
				'--main-bg-core': `url("${core}")`,
				'--main-bg-footer': `url("${footer}")`
			};
		}
	}
});
</script>

<style lang="scss" scoped>
.mainpage {
	--book-header-height: 293px;
	--book-position-x: calc(50% + 247px);
	background-image: var(--main-bg-sky);
	background-repeat: repeat-x;
	&-header {
		position: relative;
		isolation: isolate;
		min-height: var(--book-header-height);
		background: var(--main-bg-header) var(--book-position-x) top no-repeat;
		padding-bottom: 50px;

		/* The first and last rows of the tile match the book's header and footer. */
		&::before {
			content: '';
			position: absolute;
			inset: var(--book-header-height) 0 0;
			z-index: -1;
			pointer-events: none;
			background-image: var(--main-bg-core);
			background-position: var(--book-position-x) top;
			background-size: 1495px 237px;
			background-repeat: no-repeat round;
		}
		.linkHome {
			display: block;
			grid-area: top;
			cursor: pointer;
			height: 6rem;
			width: 100%;
			max-width: 540px;
		}
		.linkHome:focus-visible {
			outline: 2px solid #683522;
			outline-offset: -2px;
		}
		.header-logo {
			position: absolute;
			width: min(287px, calc(91.8% - 14.7px));
			left: calc(50% - 0.5px);
			top: 60px;
			transform: translate(-45.529954%, -45.241379%);
		}
	}
	&-center {
		grid-area: center;
		width: 100%;
		min-width: 0;
		max-width: 640px;
		display: flex;
		flex-direction: column;
		z-index: 1;
		margin-top: -15px;
	}
	/* The right-hand page of the book starts 535px right of the centre and only fits on wide screens. */
	&-right {
		display: none;
		position: absolute;
		top: 150px;
		left: calc(50% + 540px);
		z-index: 1;
	}
	&-footer {
		background-image: var(--main-bg-footer);
		background-color: white;
		background-repeat: no-repeat;
		/* The footer is one pixel narrower than the header and body. */
		background-position-x: calc(50% + 246.5px);
		min-height: 128px;
	}
}
@media (min-width: 875px) {
	.mainpage-header {
		display: grid;
		grid-template-areas: 'left top top' 'left center center';
		padding-top: 15px;
		grid-template-columns: minmax(0, 1fr) minmax(0, 540px) minmax(0, 1fr);
		grid-template-rows: 110px 1fr;
	}
}
@media (min-width: 1400px) {
	.mainpage-right {
		display: block;
	}
	/* The right-hand page shows the same links. */
	.mainpage-compactNav {
		display: none;
	}
}
@media (max-width: 875px) {
	.mainpage-header {
		display: flex;
		align-items: center;
		flex-direction: column;
	}
}
</style>
