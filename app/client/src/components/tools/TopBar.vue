<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/components/toolBar/TopBar.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors from 2025-11-21 through 2026-04-18.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<div id="topBar" :class="{ guest: !uStore.isLogged }">
		<div class="boxRoot">
			<button
				v-if="uStore.isLogged"
				type="button"
				class="connectLink"
				:aria-label="$t('pmi.openDinozMenu')"
				aria-controls="left-user-menu"
				data-testid="pmi-mobile-menu"
				@click="openLeftMenu()"
			>
				<svg class="svgIcon" focusable="false" aria-hidden="true" viewBox="0 0 24 24" data-testid="AddIcon">
					<path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z"></path>
				</svg>
			</button>
		</div>
		<div class="boxRoot">
			<span class="time">{{ time }}</span>
		</div>
		<template v-if="!uStore.isLogged">
			<div class="boxRoot guestActions">
				<DZLocale />
				<hr class="separator" />
				<a class="connectLink">
					<button class="button button--normal" @click="openRegisterMenu">{{ $t('topBar.createAccount') }}</button>
				</a>
				<hr class="separator" />
				<a class="connectLink">
					<button class="button button--normal" @click="openAuthMenu">{{ $t('topBar.login') }}</button>
				</a>
			</div>
		</template>
		<template v-else>
			<div class="boxRoot">
				<DZLocale />
				<hr class="separator" />
				<button @click="openUserMenu" class="playerBadge">
					{{ $t('topBar.menu') }}
					<span v-if="nStore.hasNotifications" class="notifications">
						{{ nStore.badgeLabel }}
					</span>
				</button>
			</div>
		</template>
	</div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import eventBus from '../../events';
import { userStore } from '../../store/userStore';
import DZLocale from '../utils/DZLocale.vue';
import { notificationStore } from '../../store/notificationStore';

export default defineComponent({
	name: 'TopBar',
	components: {
		DZLocale
	},
	setup() {
		const uStore = userStore();
		const nStore = notificationStore();
		return { uStore, nStore };
	},
	data() {
		return {
			time: '' as string,
			timer: null as number | null
		};
	},
	methods: {
		openRegisterMenu() {
			eventBus.emit('authMenu', {
				show: true,
				mode: 'register'
			});
		},
		openAuthMenu() {
			eventBus.emit('authMenu', {
				show: true,
				mode: 'login'
			});
		},
		openUserMenu() {
			eventBus.emit('userMenu', true);
		},
		openLeftMenu() {
			eventBus.emit('leftUserMenu', true);
		},
		getTime(): void {
			const day = new Date();
			this.time = day.toLocaleTimeString('fr-FR', { timeZone: 'GMT' });
		},
		syncNotificationPolling(): void {
			if (this.uStore.isLogged) {
				this.nStore.startPolling();
				return;
			}
			this.nStore.stopPolling();
			this.nStore.clear();
		}
	},
	mounted() {
		// Initial display
		this.getTime();
		// Update every second
		this.timer = window.setInterval(() => {
			this.getTime();
		}, 1000);
	},
	beforeUnmount() {
		if (this.timer) {
			clearInterval(this.timer);
		}
		this.nStore.stopPolling();
	},
	watch: {
		'uStore.id': {
			immediate: true,
			handler() {
				this.syncNotificationPolling();
			}
		}
	}
});
</script>

<style scoped lang="scss">
.notifications {
	display: flex;
	flex-flow: wrap;
	-moz-box-pack: center;
	place-content: center;
	-moz-box-align: center;
	align-items: center;
	position: absolute;
	box-sizing: border-box;
	font-family: arial, sans-serif;
	font-weight: 500;
	font-size: 0.9rem;
	min-width: 20px;
	line-height: 1;
	padding: 0px 6px;
	height: 20px;
	border-radius: 10px;
	z-index: 1;
	transition: transform 225ms cubic-bezier(0.4, 0, 0.2, 1);
	background-color: rgb(46, 125, 50);
	color: rgb(255, 255, 255);
	top: 0px;
	right: 0px;
	transform: scale(1) translate(50%, -50%);
	transform-origin: 100% 0% 0px;
}
.connectBadge {
	display: inline-flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: center;
	justify-content: center;
	position: relative;
	box-sizing: border-box;
	outline: 0px;
	border: 0px;
	margin: 0px;
	cursor: pointer;
	user-select: none;
	vertical-align: middle;
	appearance: none;
	text-decoration: none;
	font-family: arial, sans-serif;
	font-weight: 500;
	font-size: 0.6rem;
	line-height: 1.75;
	text-transform: uppercase;
	border-radius: 4px;
	transition:
		background-color 250ms cubic-bezier(0.4, 0, 0.2, 1),
		box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1),
		border-color 250ms cubic-bezier(0.4, 0, 0.2, 1),
		color 250ms cubic-bezier(0.4, 0, 0.2, 1);
	color: rgb(255, 255, 255);
	background-color: rgb(46, 125, 50);
	box-shadow:
		rgba(0, 0, 0, 0.2) 0px 3px 1px -2px,
		rgba(0, 0, 0, 0.14) 0px 2px 2px 0px,
		rgba(0, 0, 0, 0.12) 0px 1px 5px 0px;
	padding: 2px 8px;
	min-width: auto;
	&:focus-visible {
		outline: 2px solid #ffe7b0;
		outline-offset: -2px;
	}
}
.separator {
	flex-shrink: 0;
	border-width: 0px thin 0px 0px;
	border-style: solid;
	height: auto;
	align-self: stretch;
	border-color: rgb(59, 65, 81);
	margin: 4px 8px 4px 0px;
}
.boxRoot {
	height: 32px;
	background-color: rgb(17, 19, 23);
	box-shadow:
		rgba(0, 0, 0, 0.2) 0px 2px 1px -1px,
		rgba(0, 0, 0, 0.14) 0px 1px 1px 0px,
		rgba(0, 0, 0, 0.12) 0px 1px 3px 0px;
	color: rgb(183, 185, 198);
	display: flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: justify;
	justify-content: space-between;
	gap: 8px;
}
.connectLink {
	display: inline-flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: center;
	justify-content: center;
	position: relative;
	box-sizing: border-box;
	background-color: transparent;
	outline: 0px;
	border: 0px;
	margin: 0px;
	cursor: pointer;
	user-select: none;
	vertical-align: middle;
	appearance: none;
	text-decoration: none;
	text-align: center;
	flex: 0 0 auto;
	font-size: 1.2rem;
	padding: 8px;
	border-radius: 50%;
	overflow: visible;
	transition: background-color 150ms cubic-bezier(0.4, 0, 0.2, 1);
	color: rgb(254, 125, 0);
	&:focus-visible {
		outline: 2px solid #ffe7b0;
		outline-offset: -2px;
	}
}
.svgIcon {
	user-select: none;
	width: 0.8em;
	height: 0.8em;
	display: inline-block;
	fill: currentcolor;
	flex-shrink: 0;
	transition: fill 200ms cubic-bezier(0.4, 0, 0.2, 1);
	font-size: 2rem;
}
.playerLogged {
	position: relative;
	display: inline-flex;
	vertical-align: middle;
	flex-shrink: 0;
}
.playerBadge {
	display: inline-flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: center;
	justify-content: center;
	position: relative;
	box-sizing: border-box;
	background-color: transparent;
	outline: 0px;
	margin: 0px;
	cursor: pointer;
	user-select: none;
	vertical-align: middle;
	appearance: none;
	text-decoration: none;
	font-family: arial, sans-serif;
	font-weight: 500;
	font-size: 0.6rem;
	line-height: 1.75;
	text-transform: uppercase;
	min-width: 64px;
	padding: 3px 9px;
	border-radius: 4px;
	transition:
		background-color 250ms cubic-bezier(0.4, 0, 0.2, 1),
		box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1),
		border-color 250ms cubic-bezier(0.4, 0, 0.2, 1),
		color 250ms cubic-bezier(0.4, 0, 0.2, 1);
	border: 1px solid rgba(2, 136, 209, 0.5);
	color: rgb(2, 136, 209);
	&:hover {
		text-decoration: none;
		background-color: rgba(2, 136, 209, 0.04);
		border: 1px solid rgb(2, 136, 209);
	}
}
.time {
	display: inline-flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: center;
	justify-content: center;
	font-size: 1rem;
	color: rgb(2, 136, 209);
	&:hover {
		text-decoration: none;
		background-color: rgba(2, 136, 209, 0.04);
		border: 1px solid rgb(2, 136, 209);
	}
}
#topBar {
	position: sticky;
	top: 0px;
	left: 0px;
	right: 0px;
	z-index: 100;
	height: 32px;
	background-color: rgb(17, 19, 23);
	box-shadow:
		rgba(0, 0, 0, 0.2) 0px 2px 1px -1px,
		rgba(0, 0, 0, 0.14) 0px 1px 1px 0px,
		rgba(0, 0, 0, 0.12) 0px 1px 3px 0px;
	color: rgb(183, 185, 198);
	padding: 4px 8px;
	display: flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: justify;
	justify-content: space-between;
	gap: 8px;
	overflow: hidden;
}
/* Guests: no dark bar. On every page the actions take the game's own button, lie on the page's own background and scroll away with it. */
#topBar.guest {
	position: absolute;
	height: auto;
	padding: 10px 14px;
	background: none;
	box-shadow: none;
	overflow: visible;
	pointer-events: none;
	.boxRoot {
		height: auto;
		background: none;
		box-shadow: none;
		pointer-events: auto;
	}
	.separator {
		display: none;
	}
	.connectLink {
		padding: 0;
		border-radius: 0;
	}
	.button {
		width: auto;
		min-width: 108px;
		margin: 0;
		padding-inline: 14px;
		filter: drop-shadow(0 2px 3px rgb(73 36 9 / 45%));
	}
	.time {
		color: #fff7dc;
		font-size: 0.85rem;
		font-weight: bold;
		letter-spacing: 0.04em;
		text-shadow:
			0 1px 2px rgb(13 52 96 / 85%),
			0 0 6px rgb(13 52 96 / 45%);
		&:hover {
			border: 0;
			background: none;
		}
	}
	:deep(.locale-btn) {
		/* The icon is white: it sits on the brown of the game's buttons. */
		min-height: 28px;
		border-color: #e9b65a;
		border-radius: 3px;
		background: rgb(142 62 38 / 92%);
		filter: drop-shadow(0 2px 3px rgb(73 36 9 / 45%));
		&:hover {
			border-color: #ffeb7a;
			background: #c2541c;
		}
	}
}
/* The book keeps the room the bar used to take; the home banner has its own. */
:global(#topBar.guest ~ .mainpage) {
	padding-top: 48px;
}
/* Below this width the clock would lie on the gem of the logo. */
@media (max-width: 899px) {
	#topBar.guest .time {
		display: none;
	}
}
@media (max-width: 390px) {
	#topBar.guest {
		padding-inline: 8px;
		.button {
			min-width: 92px;
			padding-inline: 8px;
		}
	}
	#topBar.guest {
		gap: 4px;
		> .boxRoot:first-child {
			display: none;
		}
		.time {
			font-size: 0.875rem;
		}
	}
	.guestActions {
		gap: 4px;
		.separator {
			margin-inline-end: 0;
		}
		.connectLink {
			padding-inline: 0;
		}
		.connectBadge {
			min-height: 24px;
			padding-inline: 4px;
		}
	}
}
</style>
