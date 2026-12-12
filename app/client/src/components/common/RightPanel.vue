<!--
  Navigation column on the right-hand page of the book. It repeats the main links of the
  slide-out user menu, so wide screens reach them without opening it. MainPage hides it
  where the right-hand page does not fit on screen, and shows it there as a strip of links
  (`compact`) above the page instead, so phones and narrow windows keep the same links.
-->
<template>
	<nav class="rightPanel" :class="{ compact }" :aria-label="$t('topBar.menu')">
		<RouterLink v-for="link in links" :key="link.label" class="entry" :to="link.to">
			{{ $t(link.label) }}
		</RouterLink>
		<!-- A real link in the game's button style: DZButton leaves a router link without its href. -->
		<RouterLink class="button button--normal guide" to="/help">{{ $t('topBar.userMenu.guide') }}</RouterLink>
	</nav>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import { userStore } from '../../store/userStore';

interface PanelLink {
	label: string;
	to: string;
}

defineProps<{ compact?: boolean }>();

const user = userStore();

const links = computed<PanelLink[]>(() => {
	const news: PanelLink = { label: 'topBar.userMenu.news', to: '/news' };
	// A path, like the other entries: a named route throws where the router does not know it.
	const ranking: PanelLink = { label: 'topBar.userMenu.ranking', to: '/ranking/player/1' };
	const community: PanelLink[] = [
		{ label: 'topBar.userMenu.forum', to: '/forum' },
		{ label: 'topBar.userMenu.faq', to: '/faq' }
	];
	if (!user.isLogged) return [news, ranking, ...community];
	return [
		news,
		ranking,
		{ label: 'common.clans', to: user.clanId ? `/clan/${user.clanId}` : '/clans' },
		{ label: 'common.ingredients', to: '/ingredients' },
		{ label: 'common.inventory', to: '/inventory' },
		{ label: 'common.account', to: '/user' },
		...community
	];
});
</script>

<style lang="scss" scoped>
.rightPanel {
	/* 150 px in all, padding included: the room left on the right-hand page at 1400 px. */
	box-sizing: border-box;
	width: 150px;
	display: flex;
	flex-direction: column;
	gap: 7px;
	padding: 12px 12px 14px;
	border: 1px solid #d69e68;
	background: rgb(255 244 214 / 55%);
}
.entry {
	color: #8e3e26;
	font-size: 10pt;
	font-variant: small-caps;
	font-weight: bold;
	line-height: 1.2;
	text-decoration: underline;
	text-decoration-color: #d69e68;
	text-underline-offset: 2px;
	&:hover,
	&.router-link-active {
		color: #c2541c;
	}
	&:focus-visible {
		outline: 2px solid #683522;
		outline-offset: 2px;
	}
}
.guide {
	margin-top: 8px;
}
.rightPanel.compact {
	width: 100%;
	flex-direction: row;
	flex-wrap: wrap;
	justify-content: center;
	align-items: center;
	gap: 6px 14px;
	padding: 8px 10px;
	margin-bottom: 8px;
	.entry {
		font-size: 11pt;
		/* Big enough for a finger. */
		padding: 4px 0;
	}
	.guide {
		margin-top: 0;
	}
}
</style>
