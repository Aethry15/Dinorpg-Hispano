<template>
	<div class="dz-box bankExchange">
		<h3 class="bankExchangeTitle">
			<img :src="getImgURL('icons', 'info_button')" alt="" />
			{{ $t('bank.exchange.title') }}
			<img :src="getImgURL('icons', 'info_button')" alt="" />
		</h3>
		<div v-if="rate" class="exchangeContent">
			<div class="rateBox">
				<span>{{ $t('bankR6.buyPrice', { gold: beautifulNumber(rate.buyGold) }) }}</span>
				<span>{{ $t('bankR6.redeemPrice', { gold: beautifulNumber(rate.redeemGold) }) }}</span>
			</div>
			<dl class="walletInfo">
				<dt>{{ $t('common.treasureNotes') }}</dt>
				<dd v-html="formatContent(`${beautifulNumber(uStore.treasureTicket)} :ticket:`)" />
				<dt>{{ $t('common.goldCoins') }}</dt>
				<dd v-html="formatContent(`${beautifulNumber(uStore.gold)} :gold:`)" />
			</dl>
			<label for="bank-direction">{{ $t('bankR6.operation') }}</label>
			<select id="bank-direction" v-model="direction" :disabled="converting || pending">
				<option value="buy">{{ $t('bankR6.buy') }}</option>
				<option value="convert">{{ $t('bank.exchange.convert') }}</option>
			</select>
			<label for="treasureTicketQuantity">{{ $t('bankR6.quantity') }}</label>
			<DZInput id="treasureTicketQuantity" v-model="quantity" type="number" min="1" :disabled="converting || pending" />
			<DZButton
				class="convertButton"
				:disabled="converting || !Number.isSafeInteger(Number(quantity)) || Number(quantity) < 1"
				@click="exchange"
			>
				{{ converting ? $t('common.loading') : $t(buttonLabel) }}
			</DZButton>
		</div>
	</div>
</template>

<script lang="ts">
import type { BankExchangeRateResponse } from '@dinorpg/core/models/bank/bank.js';
import { defineComponent } from 'vue';

import { BankService, type BankDirection } from '../../services/bank.service.js';
import { userStore } from '../../store/userStore';
import { beautifulNumber } from '../../utils/beautifulNumber';
import { errorHandler } from '../../utils/errorHandler.ts';
import { formatText } from '../../utils/formatText';
import { getImgURL } from '../../utils/getImgURL';
import DZButton from '../utils/DZButton.vue';
import DZInput from '../utils/DZInput.vue';

export default defineComponent({
	name: 'BankTreasureTicketExchange',
	components: { DZButton, DZInput },
	setup() {
		return { uStore: userStore() };
	},
	data() {
		return {
			rate: null as BankExchangeRateResponse | null,
			quantity: 1 as number | string,
			direction: 'buy' as BankDirection,
			converting: false,
			pending: false
		};
	},
	computed: {
		buttonLabel(): string {
			if (this.pending) return 'bankR6.retry';
			return this.direction === 'buy' ? 'bankR6.buy' : 'bank.exchange.convert';
		}
	},
	methods: {
		getImgURL,
		beautifulNumber,
		formatContent: formatText,
		restorePending() {
			const pending = BankService.pendingExchange();
			this.pending = Boolean(pending);
			if (pending) {
				this.quantity = pending.quantity;
				this.direction = pending.direction;
			}
		},
		async exchange() {
			if (this.converting) return;
			this.converting = true;
			try {
				const result = await BankService.exchange(this.direction, Number(this.quantity));
				this.uStore.setGold(result.wallets.gold);
				this.uStore.setTicket(result.wallets.treasureTicket);
				this.$toast.open({ message: this.$t('bankR6.confirmed'), type: 'success' });
				this.quantity = 1;
				this.restorePending();
			} catch (error) {
				errorHandler.handle(error, this.$toast);
				try {
					this.restorePending();
				} catch (pendingError) {
					errorHandler.handle(pendingError, this.$toast);
				}
			} finally {
				this.converting = false;
			}
		}
	},
	async mounted() {
		try {
			this.restorePending();
			this.rate = await BankService.getExchangeRate();
		} catch (error) {
			errorHandler.handle(error, this.$toast);
		}
	}
});
</script>

<style lang="scss" scoped>
.bankExchange {
	display: flex;
	flex-direction: column;
	justify-content: center;
	gap: 8px;
	color: #ffee92;
	font-size: 10pt;
	width: min(620px, 92%);
	padding: 0 10px 12px;
	margin: 0 auto;
	.bankExchangeTitle {
		justify-content: space-evenly;
		margin: 0;
	}
	.exchangeContent {
		display: flex;
		flex-direction: column;
		gap: 12px;
		padding: 10px;
	}
	.rateBox {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		padding: 8px;
		background: rgba(0, 0, 0, 0.18);
		border: 1px solid rgba(255, 231, 170, 0.35);
	}
	.walletInfo {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 6px 12px;
		margin: 0;
		dt {
			color: #fce3bc;
		}
		dd {
			margin: 0;
			font-weight: bold;
			text-align: right;
		}
	}
	.formLine {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.quantityInput {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		input {
			width: 90px;
			text-align: center;
		}
	}
	.preview {
		margin: 0;
		text-align: center;
		font-weight: bold;
	}
	.convertButton {
		align-self: center;
		cursor: pointer;
		&:disabled {
			cursor: not-allowed;
			opacity: 0.55;
		}
	}
}
@media (max-width: 540px) {
	.bankExchange {
		.walletInfo {
			grid-template-columns: 1fr;
			text-align: center;

			dd {
				text-align: center;
			}
		}
	}
}
</style>
