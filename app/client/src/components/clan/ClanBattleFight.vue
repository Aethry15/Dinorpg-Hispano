<!-- Plays one fight of a clan battle over the board. No masters' names: each side can hold Dinoz of several clan members. -->
<template>
	<div class="fightOverlay" role="dialog" aria-modal="true" @click.self="$emit('close')">
		<div class="fightBox">
			<div class="stage">
				<Suspense v-if="fight">
					<FullFightAnimation :fight="fight" />
					<template #fallback><Loading /></template>
				</Suspense>
				<Loading v-else-if="!failed" />
			</div>
			<button class="button button--normal" type="button" @click="$emit('close')">
				{{ $t('clanBattle.backToBoard') }}
			</button>
		</div>
	</div>
</template>

<script lang="ts">
import { defineAsyncComponent, defineComponent, toRaw } from 'vue';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import type { FighterRecap } from '@dinorpg/core/models/fight/fightResult.js';
import type { FightStep } from '@dinorpg/core/models/fight/fightStep.js';
import type { preFightLoader } from '@dinorpg/core/models/fight/transpiler.js';
import { resolveFightingPlace, transpileFight } from '../../fight/transpileFight.js';
import { DojoService } from '../../services/dojo.service.js';
import { errorHandler } from '../../utils/errorHandler.js';
import Loading from '../utils/Loading.vue';

export default defineComponent({
	name: 'ClanBattleFight',
	components: {
		Loading,
		FullFightAnimation: defineAsyncComponent(() => import('../fight/FightAnimation.vue'))
	},
	props: {
		archiveId: { type: String, required: true }
	},
	emits: ['close'],
	data() {
		return {
			fight: undefined as undefined | preFightLoader,
			failed: false
		};
	},
	async mounted() {
		try {
			const { fight } = await DojoService.getSharedFight(this.archiveId);
			const history = transpileFight(
				structuredClone(toRaw(fight.fighters as FighterRecap[])),
				fight.history as FightStep[],
				this.$t,
				fight.result,
				undefined,
				undefined,
				true
			);
			if (!history) throw new Error('fight could not be read');
			this.fight = {
				...resolveFightingPlace(fight.place ?? PlaceEnum.DINOVILLE, fight.background),
				history: history.filter(step => step != undefined)
			};
		} catch (e) {
			this.failed = true;
			errorHandler.handle(e, this.$toast);
			this.$emit('close');
		}
	}
});
</script>

<style lang="scss" scoped>
.fightOverlay {
	position: fixed;
	inset: 0;
	z-index: 60;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 12px;
	background: rgb(40 20 8 / 78%);
	overflow: auto;
}
.fightBox {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 10px;
	max-width: 100%;
	padding: 12px;
	border: 2px solid #7b3a1c;
	border-radius: 8px;
	background: #fce3bb;
}
.stage {
	display: flex;
	justify-content: center;
	min-width: 300px;
	min-height: 200px;
	max-width: 100%;
	overflow: hidden;
}
</style>
