<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/pages/Fight.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors from 2026-02-09 through 2026-05-09.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<TitleHeader :title="$t('pageTitle.fight')" :header="$t('fight.pageName')" />
	<div v-if="receiptReviewRequired" class="fight-player-recovery">
		<p role="alert">{{ $t('fight.playerRecovery.receiptReview') }}</p>
		<DZButton class="button--wrap" @click="returnToDinoz">{{ $t('fight.playerRecovery.returnToDinoz') }}</DZButton>
	</div>
	<div v-else-if="fight" class="content">
		<Loading v-if="playerLoading" />
		<component
			:is="animationComponent"
			v-if="animationComponent && fightTransformed"
			:fight="fightTransformed"
			@animation-ended="showFightSummary = true"
			@animation-failed="onPlayerError('mount', $event)"
		/>
		<div v-if="playerError" class="fight-player-recovery">
			<p role="alert">{{ $t('fight.playerRecovery.error') }}</p>
			<div v-if="!showResultFromStart" class="fight-player-actions">
				<DZButton v-if="fightTransformed" class="button--wrap" @click="retryAnimation">
					{{ $t('fight.playerRecovery.retry') }}
				</DZButton>
				<DZButton class="button--wrap" @click="returnToDinoz">{{ $t('fight.playerRecovery.returnToDinoz') }}</DZButton>
			</div>
		</div>
		<FightBounce
			v-if="showFightSummary || showResultFromStart"
			:fight="fight"
			:dinozId="dinozId"
			:direct-result="showResultFromStart"
		/>
	</div>
</template>

<script lang="ts">
import { isPlayableFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import type { preFightLoader } from '@dinorpg/core/models/fight/transpiler.js';
import { type Component, defineComponent, markRaw, type PropType, toRaw } from 'vue';

import FightBounce from '../components/fight/FightBounce.vue';
import DZButton from '../components/utils/DZButton.vue';
import Loading from '../components/utils/Loading.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
import eventBus from '../events/index.js';
import { resolveFightingPlace, transpileFight } from '../fight/transpileFight.js';
import { dinozStore } from '../store/dinozStore.js';
import { localStore } from '../store/localStore.js';
import { sessionStore } from '../store/sessionStore.js';
import { userStore } from '../store/userStore.js';
import { hasFightReceiptFragment } from '../utils/fightReceiptLocation.js';
import { fightReceiptHash, parseFightReceiptReference } from '../utils/fightReceiptRecovery.js';

type PlayerError = 'prepare' | 'load' | 'mount';

export default defineComponent({
	name: 'FightPage',
	components: {
		DZButton,
		FightBounce,
		Loading,
		TitleHeader
	},
	props: {
		display: { type: Object as PropType<FightResult>, required: false }
	},
	data() {
		return {
			dinozStore: dinozStore(),
			sessionStore: sessionStore(),
			showResultFromStart: localStore().getSkipFightAnimation,
			fight: null as FightResult | null,
			receiptReviewRequired: false,
			dinozId: Number(this.$route.params.dinozId),
			lang: (localStore().getLanguage ?? 'fr').toLowerCase(),
			showFightSummary: false,
			fightTransformed: null as preFightLoader | null,
			animationComponent: null as Component | null,
			playerLoading: false,
			playerError: null as PlayerError | null
		};
	},
	methods: {
		returnToDinoz() {
			const returnTo = this.$route.query.returnTo;
			const requestedId = typeof returnTo === 'string' ? Number(returnTo) : this.dinozId;
			const returnDinozId = this.dinozStore.getDinoz(requestedId) ? requestedId : this.dinozId;
			return this.$router.replace({ name: 'DinozPage', params: { id: returnDinozId } });
		},
		onPlayerError(stage: PlayerError, error: unknown): void {
			console.error('[fight] Animation failed', stage, error);
			this.animationComponent = null;
			this.playerError = stage;
			this.showFightSummary = true;
		},
		async showFight(): Promise<void> {
			if (!this.fightTransformed || this.playerLoading || this.animationComponent) return;
			this.playerLoading = true;
			this.playerError = null;
			try {
				const { default: FightAnimation } = await import('../components/fight/FightAnimation.vue');
				if (this.playerLoading) this.animationComponent = markRaw(FightAnimation);
			} catch (error) {
				if (this.playerLoading) this.onPlayerError('load', error);
			} finally {
				this.playerLoading = false;
			}
		},
		retryAnimation(): void {
			if (this.playerError === 'load') {
				// A failed module fetch can remain cached for this document. The settled fight is already in sessionStorage.
				window.location.reload();
				return;
			}
			void this.showFight();
		}
	},
	created(): void {
		const { hash } = this.$route;
		const hasReceiptReference = hasFightReceiptFragment(hash);
		let fightResult = this.sessionStore.getUnboundFightResult;
		if (hasReceiptReference) {
			const reference = parseFightReceiptReference(hash);
			fightResult = undefined;
			if (reference && reference.dinozId === this.dinozId)
				fightResult = this.sessionStore.peekFightReceipt(userStore().id, fightReceiptHash(reference));
		}
		if (!fightResult) {
			if (hasReceiptReference) {
				void this.$router.replace({ name: 'FightReceiptPage', hash });
				return;
			}
			this.$toast.open({
				message: this.$t('toast.viewFight'),
				type: 'error'
			});
			void this.returnToDinoz();
			return;
		}
		// Dialogue, PvP and other live fights can carry their own narrative outcome semantics.
		const usesReceipt = hasReceiptReference || typeof this.$route.query.mtDungeonLeader === 'string';
		if (
			typeof fightResult.result !== 'boolean' ||
			!Array.isArray(fightResult.fighters) ||
			!Array.isArray(fightResult.history) ||
			(usesReceipt && !isPlayableFightReceipt(fightResult))
		) {
			this.receiptReviewRequired = true;
			return;
		}
		this.fight = fightResult;
		try {
			if (!fightResult.history?.length || !fightResult.fighters?.length) {
				throw new Error('The fight has no replay history or participants');
			}
			const history = transpileFight(
				structuredClone(toRaw(fightResult.fighters)),
				fightResult.history,
				this.$t,
				fightResult.result,
				fightResult.startText,
				fightResult.endText,
				fightResult.bothStand,
				fightResult.outcome
			)?.filter(step => step != null);
			if (!history?.length) {
				throw new Error('The fight history did not produce animation steps');
			}
			this.fightTransformed = {
				...resolveFightingPlace(fightResult.place, fightResult.background),
				history,
				lang: this.lang,
				statusReward: fightResult.statusReward
			};
		} catch (error) {
			this.onPlayerError('prepare', error);
			return;
		}
		void this.showFight();
	},
	beforeUnmount(): void {
		this.playerLoading = false;
	},
	unmounted(): void {
		if (!this.fight) return;
		if (this.sessionStore.getFightResult === this.fight) {
			this.sessionStore.setFightResult(undefined);
		}
		// The menu may already contain settled HP after a reload. Refresh from the server.
		void this.dinozStore.refreshDinozMenu({ silent: true }, { force: true }).catch(error => {
			console.error('[fight] Dinoz menu refresh failed', error);
		});
		void this.$refreshGold().catch(error => {
			console.error('[fight] Gold refresh failed', error);
		});
		eventBus.emit('refreshDinoz', true);
	}
});
</script>

<style lang="scss" scoped>
.content {
	display: flex;
	flex-flow: column;
	align-items: center;
}
.fight-player-recovery {
	width: min(100%, 488px);
	margin-bottom: 12px;
	padding: 12px;
	box-sizing: border-box;
	border: 1px solid #8e3e26;
	border-radius: 6px;
	background: #f7d99b;
	color: #562616;
	text-align: center;

	p {
		margin: 0 0 10px;
	}
}
.fight-player-actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	gap: 8px;
}
</style>
