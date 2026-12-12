<template>
	<div class="devourerHistory">
		<DZTable>
			<tr>
				<th class="date-header">{{ $t('scenarios.devourer.journal.date') }} (UTC)</th>
				<th class="user-header">{{ $t('scenarios.devourer.journal.attack') }}</th>
				<th class="user-header">{{ $t('scenarios.devourer.journal.defense') }}</th>
				<th class="action-header">{{ $t('scenarios.devourer.journal.action') }}</th>
			</tr>
			<tr v-for="(fight, index) in history" :key="fight.id ?? index">
				<td class="center-text">
					<time :datetime="fight.createdDate">{{ historyDateFormat.format(new Date(fight.createdDate)) }}</time>
				</td>
				<td class="center-text">
					<DZUser v-if="fight.leftUser" :user="fight.leftUser" full-name />
				</td>
				<td class="center-text">
					<DZUser v-if="fight.rightUser" :user="fight.rightUser" full-name />
					<span v-else>{{ $t('scenarios.devourer.name') }}</span>
				</td>
				<td class="action-cell">
					<div v-if="fight.id" class="icons">
						<img
							:src="getImgURL('icons', 'clipboard')"
							@click="copyToClipBoard(fight.id)"
							v-tippy="{
								content: formatContent($t('scenarios.devourer.journal.copyLink')),
								theme: 'small'
							}"
						/>
						<RouterLink :to="{ name: 'DevourerShareFight', params: { archive: fight.id } }">
							<img
								:src="getImgURL('icons', 'small_follow')"
								v-tippy="{
									content: formatContent($t('scenarios.devourer.journal.watchFight')),
									theme: 'small'
								}"
							/>
						</RouterLink>
					</div>
				</td>
			</tr>
		</DZTable>
		<div class="pagination-controls" v-if="totalPages > 1">
			<button @click="previousPage" :disabled="currentPage === 1">
				<img class="left" :src="getImgURL('button', 'button-back-arrow')" />
			</button>
			<span>{{ currentPage }} / {{ totalPages }}</span>
			<button @click="nextPage" :disabled="currentPage === totalPages">
				<img class="right" :src="getImgURL('button', 'button-back-arrow')" />
			</button>
		</div>
	</div>
</template>

<script lang="ts">
import { defineComponent, defineAsyncComponent, type PropType } from 'vue';
import { DevourerService, type DevourerHistoryResponse } from '../../services/devourer.service';
import { userStore } from '../../store/userStore';
import { errorHandler } from '../../utils/errorHandler';
import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import DZTable from '../utils/DZTable.vue';

const DZUser = defineAsyncComponent(() => import('../utils/DZUser.vue'));

export default defineComponent({
	name: 'DevourerHistoryTab',
	props: {
		dinozData: { type: Object as PropType<DinozFiche>, required: true }
	},
	components: {
		DZTable,
		DZUser
	},
	setup() {
		return { viewer: userStore() };
	},
	data() {
		return {
			currentPage: 1,
			archive: null as { context: string; data: DevourerHistoryResponse } | null,
			historyRequest: 0
		};
	},
	computed: {
		historyContext(): string | null {
			return this.viewer.id ? `${this.viewer.id}:${this.dinozData.placeId}:${this.currentPage}` : null;
		},
		history() {
			return this.archive && this.archive.context === this.historyContext ? this.archive.data.fights : [];
		},
		totalPages(): number {
			return this.archive && this.archive.context === this.historyContext ? Math.ceil(this.archive.data.total / 10) : 0;
		},
		historyDateFormat() {
			return new Intl.DateTimeFormat(this.$i18n.locale, {
				dateStyle: 'short',
				timeStyle: 'medium',
				timeZone: 'UTC'
			});
		}
	},
	watch: {
		historyContext: {
			immediate: true,
			handler() {
				this.getHistory();
			}
		}
	},
	methods: {
		copyToClipBoard(id: string | undefined) {
			if (!id) return;
			navigator.clipboard.writeText(`${window.location.origin}/devourer/share/${id}`);
			this.$toast.success(this.$t('scenarios.devourer.journal.linkCopied'));
		},
		async getHistory() {
			const request = ++this.historyRequest;
			const context = this.historyContext;
			this.archive = null;
			if (!context) return;
			try {
				const data = await DevourerService.getHistory(this.dinozData.placeId, this.currentPage);
				if (request === this.historyRequest && context === this.historyContext) this.archive = { context, data };
			} catch (e) {
				if (request === this.historyRequest) errorHandler.handle(e, this.$toast);
			}
		},
		nextPage() {
			this.currentPage++;
		},
		previousPage() {
			this.currentPage--;
		}
	}
});
</script>

<style lang="scss" scoped>
.devourerHistory {
	width: 100%;
}
.date-header {
	width: 50px;
}
.center-text {
	text-align: center;
}
.action-cell {
	padding: 0 !important;
	height: 1px;
}
.icons {
	display: flex;
	justify-content: center;
	align-items: center;
	height: 100%;
	width: 100%;
	gap: 8px;
	img {
		cursor: pointer;
	}
	a {
		display: flex;
		align-items: center;
	}
}
.pagination-controls {
	display: flex;
	justify-content: center;
	align-items: center;
	gap: 15px;
	margin-top: 10px;
	button {
		background: none;
		border: none;
		cursor: pointer;
		img {
			width: 13px;
			&.right {
				transform: scaleX(-1);
			}
		}
		&:disabled {
			opacity: 0.5;
			cursor: not-allowed;
		}
	}
}
</style>
