<template>
	<Transition name="opacity">
		<div v-show="authMenuCalled" class="backDrop" @click="close"></div>
	</Transition>
	<Transition name="slide">
		<div v-show="authMenuCalled" class="root">
			<div class="menu">
				<div class="menu-close">
					<button @click="close" class="burgerClose">
						<svg class="svgIcon" focusable="false" aria-hidden="true" viewBox="0 0 24 24" data-testid="MenuIcon">
							<path d="M3 18h18v-2H3zm0-5h18v-2H3zm0-7v2h18V6z"></path>
						</svg>
					</button>
				</div>
				<h2 class="menu-name">
					{{ mode === 'register' ? $t('topBar.createAccount') : $t('topBar.login') }}
				</h2>
			</div>
			<BrandLogo v-if="authMenuCalled" class="auth-brand" />
			<div class="formWrapper">
				<AccountIdentity v-if="showRecovery" mode="recovery" />
				<template v-else-if="mode === 'register'">
					<p v-if="admissionSeats" class="admission-seats">{{ $t('betaAdmission.seats', admissionSeats) }}</p>
					<BetaAdmissionForm v-if="admissionOpen && authMenuCalled" />
					<p v-else role="status">{{ $t(admissionMessage) }}</p>
				</template>
				<form v-else @submit.prevent="submitAccount">
					<label for="name">{{ $t('topBar.authMenu.name') }}</label>
					<input v-model="name" type="text" id="name" :placeholder="$t('topBar.authMenu.namePlaceholder')" />
					<label for="password">{{ $t('topBar.authMenu.password') }}</label>
					<input
						v-model="password"
						type="password"
						id="password"
						:placeholder="$t('topBar.authMenu.passwordPlaceholder')"
					/>
					<button type="submit">{{ $t('topBar.login') }}</button>
				</form>
				<button v-if="mode === 'login'" type="button" @click="showRecovery = !showRecovery">
					{{ $t(showRecovery ? 'topBar.login' : 'accountIdentity.recoveryRequest') }}
				</button>
			</div>
		</div>
	</Transition>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

import eventBus from '../../events';
import { UserService } from '../../services';
import AccountIdentity from '../account/AccountIdentity.vue';
import BrandLogo from '../common/BrandLogo.vue';
import BetaAdmissionForm from './BetaAdmissionForm.vue';

export default defineComponent({
	name: 'AuthMenu',
	components: { BrandLogo, AccountIdentity, BetaAdmissionForm },
	data() {
		return {
			authMenuCalled: false,
			showRecovery: false,
			mode: 'register',
			name: '',
			password: '',
			admissionMessage: 'common.loading',
			admissionOpen: false,
			admissionSeats: null as { capacity: number; admitted: number; available: number } | null,
			admissionRequest: 0
		};
	},
	methods: {
		close() {
			this.admissionRequest++;
			this.authMenuCalled = false;
			this.showRecovery = false;
		},
		async readAdmissionStatus() {
			const request = ++this.admissionRequest;
			this.admissionMessage = 'common.loading';
			this.admissionOpen = false;
			this.admissionSeats = null;
			let message = 'betaAdmission.unavailable';
			try {
				const { open, capacity, admitted, available } = await UserService.getAdmissionStatus();
				if (request !== this.admissionRequest) return;
				this.admissionOpen = open === true;
				if (capacity != null && admitted != null && available != null) {
					this.admissionSeats = { capacity, admitted, available };
				}
				if (open === false) message = import.meta.env.VITE_OFFICIAL_PRODUCTION ? 'betaAdmission.officialClosed' : 'betaAdmission.closed';
			} catch {
				// Registration remains unavailable when the server state cannot be read.
			}
			if (request === this.admissionRequest) this.admissionMessage = message;
		},
		async submitAccount() {
			try {
				const targetUrl =
					typeof this.$route.query.returnUrl === 'string' && this.$route.query.returnUrl.startsWith('/')
						? this.$route.query.returnUrl
						: '/news';
				await UserService.login(this.name, this.password);
				sessionStorage.setItem(
					'authToast',
					JSON.stringify({
						message: this.$t('topBar.authMenu.welcomeBack', { name: this.name }),
						type: 'success'
					})
				);
				this.close();
				window.location.assign(targetUrl);
			} catch (e: any) {
				const data = e.response?.data;
				const msg = data?.message ?? 'unknown';
				const params = data?.params ?? {};
				this.$toast.error(this.$t(`toast.${msg}`, { ...params, name: this.name }));
			}
		}
	},
	mounted() {
		eventBus.on('authMenu', e => {
			this.admissionRequest++;
			this.authMenuCalled = e.show;
			this.mode = e.mode;
			if (e.show) {
				this.name = '';
				this.password = '';
				this.showRecovery = false;
				if (e.mode === 'register') void this.readAdmissionStatus();
			}
		});
	}
});
</script>

<style scoped lang="scss">
.backDrop {
	position: fixed;
	display: flex;
	-moz-box-align: center;
	align-items: center;
	-moz-box-pack: center;
	justify-content: center;
	inset: 0px;
	background-color: rgba(0, 0, 0, 0.5);
	z-index: 1;
	opacity: 1;
}
.root {
	box-shadow:
		rgba(0, 0, 0, 0.2) 0px 8px 10px -5px,
		rgba(0, 0, 0, 0.14) 0px 16px 24px 2px,
		rgba(0, 0, 0, 0.12) 0px 6px 30px 5px;
	overflow-y: auto;
	display: flex;
	flex-direction: column;
	height: 100%;
	flex: 1 0 auto;
	z-index: 1200;
	position: fixed;
	top: 0px;
	outline: 0px;
	right: 0px;
	width: 310px;
	max-width: 100vw;
	background-color: rgb(17, 19, 23);
	color: rgb(183, 185, 198);
	background-image: none;
}
.auth-brand {
	flex: none;
	width: calc(100% - 32px);
	max-width: 278px;
	margin: 0.35rem auto 0;
}
.menu {
	display: flex;
	-moz-box-align: stretch;
	align-items: stretch;
	color: rgb(255, 255, 255);
	&-close {
		display: flex;
		-moz-box-align: center;
		align-items: center;
		background-color: rgb(254, 181, 0);
	}
	&-name {
		margin: 0px;
		min-width: 0;
		font-size: 29px;
		letter-spacing: -0.24px;
		font-family: arial, sans-serif;
		line-height: 1.2;
		font-weight: 600;
		text-align: right;
		background-color: rgb(254, 125, 0);
		-moz-box-flex: 1;
		flex-grow: 1;
		padding-left: 16px;
		padding-right: 16px;
		overflow-wrap: anywhere;
	}
}
.burgerClose {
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
	border-radius: 50%;
	overflow: visible;
	transition: background-color 150ms cubic-bezier(0.4, 0, 0.2, 1);
	padding: 5px;
	font-size: 1.2rem;
	color: rgb(255, 255, 255);
}
.svgIcon {
	user-select: none;
	width: 0.8em;
	display: inline-block;
	fill: currentcolor;
	flex-shrink: 0;
	transition: fill 200ms cubic-bezier(0.4, 0, 0.2, 1);
	font-size: 2rem;
}
.formWrapper {
	padding: 14px 16px;
	display: flex;
	flex-direction: column;
	gap: 12px;
}
form {
	display: flex;
	flex-direction: column;
	gap: 10px;
}
label {
	font-size: 14px;
	font-weight: 600;
	color: rgb(254, 181, 0);
	text-transform: uppercase;
	letter-spacing: 0.5px;
}
.formWrapper :deep(input:not([type='checkbox'], [type='radio'])) {
	box-sizing: border-box;
	width: 100%;
	min-height: 36px;
	padding: 7px 9px;
	border-radius: 6px;
	border: 1px solid rgba(255, 255, 255, 0.15);
	background-color: rgba(255, 255, 255, 0.05);
	color: rgb(230, 230, 230);
	font-size: 14px;
	transition:
		border-color 0.2s ease,
		background-color 0.2s ease;
	&::placeholder {
		color: rgba(255, 255, 255, 0.35);
	}
	&:focus {
		outline: none;
		border-color: rgb(254, 181, 0);
		background-color: rgba(255, 255, 255, 0.1);
	}
}
.formWrapper :deep(fieldset) {
	min-width: 0;
	overflow-wrap: anywhere;
}
.formWrapper :deep(label > input:not([type='checkbox'], [type='radio'])) {
	display: block;
	margin-top: 3px;
}
.formWrapper :deep(button) {
	box-sizing: border-box;
	display: block;
	width: 100%;
	min-height: 44px;
	padding: 10px 12px;
	background-color: rgb(254, 125, 0);
	color: #2a180c;
	font-family: inherit;
	font-size: 15px;
	font-weight: 700;
	border: none;
	border-radius: 6px;
	cursor: pointer;
	transition: background-color 0.25s ease;
	&:hover {
		background-color: rgb(255, 150, 40);
	}
	&:active {
		background-color: rgb(230, 110, 0);
		transform: scale(0.98);
	}
	&:focus-visible {
		outline: 2px solid #ffdf9b;
		outline-offset: 3px;
	}
	&:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
}
.formWrapper :deep(form + form) {
	margin-top: 16px;
}
.name-ok {
	color: #52ff70;
	font-size: 12px;
	margin-top: -10px;
}
.name-bad {
	color: #ff5252;
	font-size: 12px;
	margin-top: -10px;
}
.rulesAcceptance {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	margin-top: 4px;
}

.rulesAcceptanceLabel {
	display: flex;
	align-items: flex-start;
	gap: 10px;
	color: rgb(183, 185, 198);
	font-size: 13px;
	font-weight: 400;
	line-height: 1.4;
	letter-spacing: normal;
	text-transform: none;
	cursor: pointer;

	input[type='checkbox'] {
		appearance: none;
		flex: 0 0 auto;
		display: grid;
		place-content: center;
		width: 20px;
		height: 20px;
		margin: 0;
		margin-top: 1px;
		padding: 0;
		border: 1px solid rgba(255, 255, 255, 0.15);
		border-radius: 6px;
		background-color: rgba(255, 255, 255, 0.05);
		cursor: pointer;
		transition:
			border-color 0.2s ease,
			background-color 0.2s ease,
			box-shadow 0.2s ease;

		&::before {
			width: 10px;
			height: 6px;
			border-bottom: 2px solid white;
			border-left: 2px solid white;
			content: '';
			transform: rotate(-45deg) scale(0);
			transition: transform 0.15s ease;
		}

		&:hover {
			border-color: rgba(254, 181, 0, 0.65);
			background-color: rgba(255, 255, 255, 0.1);
		}

		&:focus-visible {
			outline: none;
			border-color: rgb(254, 181, 0);
			box-shadow: 0 0 0 3px rgba(254, 181, 0, 0.15);
		}

		&:checked {
			border-color: rgb(254, 125, 0);
			background-color: rgb(254, 125, 0);

			&::before {
				transform: translateY(-1px) rotate(-45deg) scale(1);
			}
		}

		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}

	a {
		color: rgb(254, 181, 0);
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 2px;

		&:hover {
			color: rgb(255, 150, 40);
		}
	}
}
.slide-enter-active,
.slide-leave-active {
	transition: all 0.5s ease;
}
.slide-enter-from,
.slide-leave-to {
	transform: translateX(100%);
}
.slide-enter-to,
.slide-leave-from {
	transform: translateX(0);
}
.opacity-enter-active {
	transition: all 0.3s ease-out;
}
.opacity-enter-from,
.opacity-leave-to {
	opacity: 0;
}
.opacity-enter-to,
.opacity-leave-from {
	opacity: 1;
}
</style>
