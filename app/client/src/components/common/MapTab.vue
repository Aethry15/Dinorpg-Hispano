<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/components/common/MapTab.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors from 2026-02-09 through 2026-08-04.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<div id="boxMap">
		<WorldMap :dinozData="dinozData" :key="dinozData.borderPlace[0]" />
		<p class="placeName" v-if="dinozData">
			{{ $t(`place.name.${getPlaceName(dinozData.placeId)}`) }}
		</p>
	</div>
	<div class="defenders-box" v-if="territory && territory.context === territoryContext">
		<div v-if="territory.data.ownerName !== null" class="defenders-title">
			{{ $t('scenarios.devourer.controlledBy') }}
			<span class="territory-owner">{{ territory.data.ownerName }}</span>
		</div>
		<div v-else class="defenders-title">{{ $t('scenarios.devourer.unoccupied') }}</div>
		<div v-if="territory.data.myDefenders?.length" class="defenders-list">
			<figure v-for="dinoz in territory.data.myDefenders" :key="dinoz.id" class="defender-dinoz">
				<DinozAnimation :display="dinoz.display" :life="100" alt="" />
				<figcaption>
					{{ dinoz.name }}
					<small>{{ $t('scenarios.devourer.defenderLevel', { level: dinoz.level }) }}</small>
				</figcaption>
			</figure>
		</div>
		<div class="defenders-attacks">
			{{ $t('scenarios.devourer.attacksLeft', { count: territory.data.attacksLeft }) }}
		</div>
	</div>
	<p class="placeDesc" v-if="dinozData">
		{{ $t(`place.description.${getPlaceName(dinozData.placeId)}`) }}
	</p>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue';
import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { getClinicDisplayPlaceKey } from '@dinorpg/core/models/place/clinicPlace.js';
import { placeList } from '../../constants/place';
import DevourerService, { type DevourerTerritoryResponse } from '../../services/devourer.service';
import WorldMap from './WorldMap.vue';
import DinozAnimation from '../dinoz/DinozAnimation.vue';
import { userStore } from '../../store/userStore';
import eventBus from '../../events';

export default defineComponent({
	name: 'MapTab',
	props: { dinozData: { type: Object as PropType<DinozFiche>, required: true } },
	components: {
		WorldMap,
		DinozAnimation
	},
	setup() {
		return { viewer: userStore() };
	},
	data() {
		return {
			territory: null as { context: string; data: DevourerTerritoryResponse } | null,
			territoryRequest: 0
		};
	},
	computed: {
		isDevourer(): boolean {
			const pId = this.dinozData?.placeId;
			return (
				pId === PlaceEnum.DEVOREUSE_DE_L_EST ||
				pId === PlaceEnum.DEVOREUSE_DE_L_OUEST ||
				pId === PlaceEnum.DEVOREUSE_DU_NORD
			);
		},
		territoryContext(): string | null {
			return this.isDevourer && this.viewer.id ? `${this.viewer.id}:${this.dinozData.placeId}` : null;
		}
	},
	watch: {
		territoryContext: {
			immediate: true,
			async handler() {
				await this.fetchTerritory();
			}
		}
	},
	mounted() {
		eventBus.on('refreshDevourerDefenders', this.fetchTerritory);
	},
	beforeUnmount() {
		eventBus.off('refreshDevourerDefenders', this.fetchTerritory);
		this.territoryRequest++;
	},
	methods: {
		async fetchTerritory() {
			const request = ++this.territoryRequest;
			const context = this.territoryContext;
			this.territory = null;
			if (!context) return;
			try {
				const data = await DevourerService.getTerritory(this.dinozData.placeId);
				if (request === this.territoryRequest && context === this.territoryContext) {
					this.territory = { context, data };
				}
			} catch {
				if (request === this.territoryRequest) console.error('Failed to load devourer territory');
			}
		},
		changeTimezone(date: Date, ianatz: string) {
			const invdate = new Date(
				date.toLocaleString('en-US', {
					timeZone: ianatz
				})
			);
			const diff = date.getTime() - invdate.getTime();
			return new Date(date.getTime() - diff); // needs to substract
		},
		getPlaceName(placeId: number): string {
			const place = placeList.find(place => place.placeId === placeId);
			if (!place) return '';
			const today = this.changeTimezone(new Date(), 'GMT');
			if (place.placeId === 29) {
				const day = today.getDay();
				switch (day) {
					case 1:
					case 2:
					case 5:
						return 'marais';
					case 4:
					case 6:
						return 'marais_flood';
					case 0:
					case 3:
						return 'marais_fog';
					default:
						return 'marais';
				}
			}
			return getClinicDisplayPlaceKey(placeId, this.dinozData.displayPlaceId, place.name);
		}
	}
});
</script>

<style lang="scss" scoped>
.placeDesc {
	padding: 5px;
	font-size: 9pt;
	line-height: 10.5pt;
	font-style: italic;
	color: #fdf1c4;
	text-align: justify;
	cursor: help;
	background-color: #cd8956;
	border-radius: 10px;
	max-width: 95%;
}
#boxMap {
	display: block;
	width: 95%;
	height: 275px;
	border: 1px solid #874b2e;
	outline: 2px solid #cc8557;
	padding: 1px;
}
.placeName {
	margin-top: 1px;
	display: block;
	height: 20px;
	padding-left: 8px;
	padding-top: 4px;
	color: #ffee92;
	font-size: 12pt;
	font-variant: small-caps;
	font-weight: bold;
	background-color: #bc683c;
	border-radius: 0px;
	text-align: justify;
}

.defenders-box {
	margin-top: 10px;
	padding: 5px;
	border: 1px solid #874b2e;
	background-color: #cd8956;
	border-radius: 5px;
	color: #fdf1c4;
	width: 95%;
}

.defenders-title {
	font-weight: bold;
	text-align: center;
	margin-bottom: 5px;
	font-size: 10pt;
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: center;
	gap: 5px;
}

.territory-owner {
	background-color: #9a4029;
	color: #fff3b3;
	border-radius: 4px;
	padding: 2px 5px;
	overflow-wrap: anywhere;
}

.defenders-list {
	display: flex;
	justify-content: center;
	gap: 5px;
	flex-wrap: wrap;
	flex-direction: row;
	margin-bottom: 5px;
}

.defenders-attacks {
	font-size: 0.8em;
	color: #402617;
	text-align: center;
	font-style: italic;
}

.defender-dinoz {
	display: flex;
	flex-direction: column;
	align-items: center;
	margin: 0;
	width: 84px;
	text-align: center;
	font-size: 9pt;
	overflow-wrap: anywhere;

	:deep(img) {
		width: 84px;
		height: 73px;
		object-fit: contain;
	}
	small {
		display: block;
	}
}
</style>
