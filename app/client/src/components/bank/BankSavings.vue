<template>
	<div class="dz-box bankSavings">
		<h3 class="bankSavingsTitle">
			<img :src="getImgURL('button', 'info_button')" alt="info_button" />
			{{ $t('bank.savings.title') }}
			<img :src="getImgURL('button', 'info_button')" alt="info_button" />
		</h3>
		<div v-if="dataLoaded" class="savingsContent">
			<div class="walletBox">
				<span>{{ $t('common.goldCoins') }}</span>
				<strong v-html="formatContent(`${beautifulNumber(uStore.gold)} :gold:`)" />
			</div>
			<p>{{ $t('bankR6.savingsClosed') }}</p>
			<div class="activeSavings">
				<h4>{{ $t('bank.savings.activeTitle') }}</h4>
				<p v-if="savings.length === 0" class="empty">
					{{ $t('bank.savings.empty') }}
				</p>
				<div v-for="savingItem in activeSavings" :key="savingItem.id" class="savingItem">
					<div class="savingInfo">
						<strong v-html="formatContent(`${beautifulNumber(savingItem.amount)} :gold:`)" />
						<span>
							{{ $t('bank.savings.itemDuration', { days: savingItem.durationDays }) }}
						</span>
						<span
							v-html="
								formatContent(
									$t('bank.savings.itemGain', {
										gold: beautifulNumber(savingItem.interestGold),
										total: beautifulNumber(savingItem.totalGold)
									})
								)
							"
						/>
						<span>
							{{ savingDateLabel(savingItem.unlockAt) }}
						</span>
					</div>
					<DZButton
						v-if="!savingItem.claimedAt"
						size="small"
						:disabled="!savingItem.canClaim || claimingId === savingItem.id"
						@click="claimSaving(savingItem.id)"
					>
						{{ $t('bank.savings.claim') }}
					</DZButton>
				</div>
			</div>
		</div>
	</div>
</template>

<script lang="ts">
import type { BankSavingResponse } from '@dinorpg/core/models/bank/bank.js';
import { defineComponent } from 'vue';

import { BankService } from '../../services/bank.service';
import { userStore } from '../../store/userStore';
import { beautifulNumber } from '../../utils/beautifulNumber';
import { formatText } from '../../utils/formatText';
import { getImgURL } from '../../utils/getImgURL';
import DZButton from '../utils/DZButton.vue';
import { errorHandler } from '../../utils/errorHandler.ts';

export default defineComponent({
	name: 'BankSavings',
	components: {
		DZButton
	},
	setup() {
		const uStore = userStore();
		return {
			uStore
		};
	},
	data() {
		return {
			savings: [] as BankSavingResponse[],
			dataLoaded: false,
			claimingId: null as string | null
		};
	},
	computed: {
		activeSavings(): BankSavingResponse[] {
			return this.savings.filter(saving => !saving.claimedAt);
		}
	},
	methods: {
		getImgURL,
		beautifulNumber,
		formatContent: formatText,
		async loadSavings() {
			try {
				this.dataLoaded = false;
				const result = await BankService.getSavings();
				this.savings = result.savings;
			} catch {
				this.$toast.open({
					message: this.$t('toast.bank.savings.loadError'),
					type: 'error'
				});
			} finally {
				this.dataLoaded = true;
			}
		},
		async claimSaving(id: string) {
			this.claimingId = id;
			try {
				const result = await BankService.claimSaving(id);
				this.uStore.setGold(result.wallets.gold);
				this.savings = this.savings.map(saving => (saving.id === id ? result.saving : saving));
				this.$toast.open({
					message: formatText(
						this.$t('toast.bank.savings.claimSuccess', {
							gold: beautifulNumber(result.saving.totalGold)
						})
					),
					type: 'success'
				});
			} catch (err) {
				errorHandler.handle(err, this.$toast);
			} finally {
				this.claimingId = null;
			}
		},
		savingDateLabel(date: string) {
			return this.$t('bank.savings.unlockAt', {
				date: new Intl.DateTimeFormat(this.$i18n.locale, {
					dateStyle: 'short',
					timeStyle: 'short'
				}).format(new Date(date))
			});
		}
	},
	mounted() {
		this.loadSavings();
	}
});
</script>

<style lang="scss" scoped>
.bankSavings {
	width: min(620px, 95%);
	padding: 0 10px 12px;
	color: #ffee92;
	font-size: 10pt;
	.bankSavingsTitle {
		justify-content: space-evenly;
	}
	.savingsContent {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 10px;
	}
	.walletBox {
		display: flex;
		justify-content: center;
		gap: 8px;
		padding: 8px;
		background: rgba(0, 0, 0, 0.18);
		border: 1px solid rgba(255, 231, 170, 0.35);
	}
	.savingForm {
		display: grid;
		grid-template-columns: 1fr;
		gap: 6px;
		justify-items: center;
	}
	.preview {
		margin: 4px 0;
		text-align: center;
		font-weight: bold;
	}
	.activeSavings {
		display: flex;
		flex-direction: column;
		gap: 8px;
		h4 {
			margin: 0;
			text-align: center;
			color: #fce3bc;
		}
	}
	.empty {
		margin: 0;
		text-align: center;
	}
	.savingItem {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 8px;
		background: rgba(0, 0, 0, 0.16);
		border: 1px solid rgba(255, 231, 170, 0.25);
	}
	.savingInfo {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.maxDeposit {
		margin: 0;
		text-align: center;
		font-size: 9pt;
		opacity: 0.85;
	}
}
@media (max-width: 540px) {
	.bankSavings {
		.savingItem {
			flex-direction: column;
			text-align: center;
		}
	}
}
</style>
