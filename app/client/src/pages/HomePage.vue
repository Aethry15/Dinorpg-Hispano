<template>
	<div class="homepage">
		<div class="homepage-container">
			<img class="homepage-banner" :src="getImgURL('background', 'background_hispano')" alt="DinoRPG" />
			<div class="homepage-content">
				<div class="homepage-menu">
					<div>
						<DZButton @click="openAuthMenu">{{ $t('homepage.connexion') }}</DZButton>
						<DZButton href="/news">{{ $t('homepage.news') }}</DZButton>
					</div>
					<div>
						<DZButton href="/ranking/player/1">{{ $t('homepage.ranking') }}</DZButton>
					</div>
					<DZButton class="helpButton" href="/help">{{ $t('homepage.help') }}</DZButton>
				</div>
				<Suspense>
					<FightAnimation :key="$i18n.locale" :fight="getFight()" />
					<template #fallback> <Loading /> </template>
				</Suspense>
			</div>
		</div>
	</div>
</template>

<script lang="ts">
import { defineAsyncComponent, defineComponent } from 'vue';
import { getImgURL } from '../utils/getImgURL';
import eventBus from '../events';
import DZButton from '../components/utils/DZButton.vue';
import {
	DinoAction,
	EmoteBehaviour,
	EmoteList,
	EntranceEffect,
	FinishState,
	type preFightLoader
} from '@dinorpg/core/models/fight/transpiler.js';

export default defineComponent({
	name: 'HomePage',
	components: {
		DZButton,
		FightAnimation: defineAsyncComponent(() => import('../components/fight/FightAnimation.vue'))
	},
	mounted() {
		const sessionExpired = sessionStorage.getItem('sessionExpired');
		if (sessionExpired) {
			sessionStorage.removeItem('sessionExpired');
			this.$toast.open({
				message: this.$t('toast.Session_expired'),
				type: 'error'
			});
		}
	},
	methods: {
		getImgURL,
		openAuthMenu(e: any) {
			e.preventDefault();
			eventBus.emit('authMenu', {
				show: true,
				mode: 'login'
			});
		},
		getFight(): preFightLoader {
			return {
				bg: 's_dnv',
				top: 70,
				bottom: 0,
				ground: 0,
				history: [
					{
						action: DinoAction.ADD,
						fighter: {
							props: [],
							dino: true,
							life: 130,
							maxLife: 130,
							name: 'TESTEO',
							side: true,
							scale: 2.4,
							fid: 0,
							gfx: '262uKoQjGgjcM000',
							entrance: EntranceEffect.GROW
						}
					},
					{
						action: DinoAction.WAIT,
						time: 800
					},
					{
						action: DinoAction.TEXT,
						message: this.$t('homepage.fight.message1')
					},
					{
						action: DinoAction.TEXT,
						message: this.$t('homepage.fight.message2')
					},
					{
						action: DinoAction.SHAKE,
						force: 10,
						frict: 0.9
					},
					{
						action: DinoAction.ADD,
						fighter: {
							props: [],
							dino: false,
							life: 20,
							maxLife: 20,
							name: 'Gupión',
							side: false,
							scale: 1,
							fid: 1,
							gfx: 'goupi',
							entrance: EntranceEffect.RUN
						}
					},
					{
						action: DinoAction.TEXT,
						message: this.$t('homepage.fight.message3')
					},
					{
						action: DinoAction.EMOTE,
						fids: [0],
						emote: EmoteList.Angry,
						behaviour: EmoteBehaviour.Bounce
					},
					{
						action: DinoAction.WAIT,
						time: 600
					},
					{
						action: DinoAction.GOTO,
						fid: 0,
						tid: 1
					},
					{
						action: DinoAction.DAMAGES,
						fid: 0,
						tid: 1,
						damages: 8
					},
					{
						action: DinoAction.RETURN,
						fid: 0
					},
					{
						action: DinoAction.GOTO,
						fid: 1,
						tid: 0
					},
					{
						action: DinoAction.DAMAGES,
						fid: 1,
						tid: 0,
						damages: 3
					},
					{
						action: DinoAction.RETURN,
						fid: 1
					},
					{
						action: DinoAction.GOTO,
						fid: 0,
						tid: 1
					},
					{
						action: DinoAction.DAMAGES,
						fid: 0,
						tid: 1,
						damages: 12
					},
					{
						action: DinoAction.DEAD,
						fid: 1
					},
					{
						action: DinoAction.RETURN,
						fid: 0
					},
					{
						action: DinoAction.TALK,
						fid: 0,
						message: this.$t('homepage.fight.message4')
					},
					{
						action: DinoAction.TEXT,
						message: this.$t('homepage.fight.message5')
					},
					{
						action: DinoAction.WAIT,
						time: 300
					},
					{
						action: DinoAction.FINISH,
						left: FinishState.STAND,
						right: FinishState.STAND
					}
				]
			};
		}
	}
});
</script>

<style lang="scss" scoped>
.homepage {
	position: relative;
	min-width: 100%;
	min-height: 100vh;
	background: #fff;
	padding-bottom: 400px;
	&-container {
		position: relative;
		width: 100%;
		max-width: 1920px;
		margin: 0 auto;
	}
	&-banner {
		width: 100%;
		height: auto;
		display: block;
	}
	&-content {
		position: absolute;
		top: 68%;
		left: 50%;
		transform: translateX(-50%);
		width: 100%;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 30px;
	}
	&-menu {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		& > div {
			display: flex;
			gap: 12px;
		}
	}
	&-lastNews {
		background-color: #000;
		margin-bottom: 10px;
		padding: auto;
		color: #fff;
		max-width: 490px;
	}
}
</style>
