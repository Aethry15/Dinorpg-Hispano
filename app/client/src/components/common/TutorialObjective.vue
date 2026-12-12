<template>
	<section v-if="tutorialStore.isVisible && objective" class="tutorial-objective">
		<img :src="getImgURL('background', 'tuto_bg_header')" class="tutorial-objective__header" alt="" />
		<div class="tutorial-objective__body">
			<div class="tutorial-objective__content">
				<div class="tutorial-objective__infos">
					<div class="tutorial-objective__title">
						{{
							t('tutorial.objective', {
								title: t(`tutorial.objectives.${objective.id}.title`)
							})
						}}
					</div>
					<div class="tutorial-objective__text" v-html="t(`tutorial.objectives.${objective.id}.begin`)" />
					<button
						v-if="objective.id === 'end'"
						type="button"
						class="button tutorial-objective__finish"
						:disabled="finishing || confirmSkip"
						@click="finishTutorial"
					>
						{{ t('tutorial.finish') }}
					</button>
				</div>
				<div class="tutorial-objective__swf">
					<AnimatedNPC NPC="michel" />
				</div>
			</div>
		</div>
		<img :src="getImgURL('background', 'tuto_bg_footer')" class="tutorial-objective__footer" alt="" />
		<button type="button" class="tutorial-objective__close" :title="t('tutorial.close')" @click="tutorialStore.hide()">
			<img :src="getImgURL('icons', 'small_delete')" alt="" />
		</button>
	</section>
	<div v-if="tutorialStore.tutorial && !tutorialStore.tutorial.completed" class="tutorial-skip">
		<template v-if="confirmSkip">
			<p>{{ t('tutorial.skipConfirm') }}</p>
			<div class="tutorial-skip__actions">
				<button type="button" class="button" :disabled="skipping" @click="skipTutorial">
					{{ t('tutorial.skip') }}
				</button>
				<button type="button" class="button" :disabled="skipping" @click="cancelSkip">
					{{ t('tutorial.skipCancel') }}
				</button>
			</div>
			<p v-if="skipFailed" role="alert">{{ t('tutorial.skipFailed') }}</p>
		</template>
		<button v-else type="button" class="tutorial-skip__link" :disabled="finishing" @click="confirmSkip = true">
			{{ t('tutorial.skip') }}
		</button>
	</div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useTutorialStore } from '../../store/tutorialStore';
import AnimatedNPC from './AnimatedNPC.vue';
import { UserService } from '../../services/user.service.js';
import { userStore } from '../../store/userStore';

const { t } = useI18n();

const tutorialStore = useTutorialStore();
const uStore = userStore();

const objective = computed(() => tutorialStore.currentObjective);

const finishing = ref(false);
const confirmSkip = ref(false);
const skipping = ref(false);
const skipFailed = ref(false);

onMounted(() => {
	void tutorialStore.load();
});

function cancelSkip() {
	confirmSkip.value = false;
	skipFailed.value = false;
}

async function skipTutorial() {
	if (skipping.value) return;
	skipping.value = true;
	skipFailed.value = false;
	try {
		await tutorialStore.skip();
		cancelSkip();
	} catch {
		skipFailed.value = true;
	} finally {
		skipping.value = false;
	}
}

async function finishTutorial(): Promise<void> {
	if (finishing.value || objective.value?.id !== 'end') {
		return;
	}
	finishing.value = true;
	try {
		await tutorialStore.sendEvent('TUTORIAL_FINISHED');
		/*
		 * TUTORIAL_FINISHED donne 1000 pièces d'or.
		 * On recharge les données venant du serveur plutôt
		 * que de modifier artificiellement le wallet côté client.
		 */
		const user = await UserService.me();
		uStore.setUser(user);
	} catch (err) {
		console.error('[tutorial] Failed to finish tutorial', err);
	} finally {
		finishing.value = false;
	}
}
</script>

<style scoped>
.tutorial-objective {
	position: relative;
	width: 100%;
	margin-top: 10px;
	margin-bottom: 12px;
	box-sizing: border-box;
	color: #fff4c4;
}
.tutorial-objective__header,
.tutorial-objective__footer {
	display: block;
	width: 100%;
	height: auto;
	user-select: none;
	pointer-events: none;
}
.tutorial-objective__body {
	width: 100%;
	background-image: url('../../assets/background/tuto_bg_pix.webp');
	background-repeat: repeat-y;
	background-position: top center;
	background-size: 100% auto;
}
.tutorial-objective__content {
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 6px 14px 8px;
}
.tutorial-objective__infos {
	flex: 1;
	min-width: 0;
}
.tutorial-objective__title {
	margin-bottom: 6px;
	font-weight: 700;
	text-transform: uppercase;
	color: #ffe26d;
	background: #441c0e;
	box-sizing: border-box;
}
.tutorial-objective__text {
	font-size: 14px;
	font-style: italic;
	line-height: 1.35;
}
.tutorial-objective__finish {
	margin-top: 10px;
}
.tutorial-objective__close {
	position: absolute;
	top: -19.5px;
	right: 4px;
	display: flex;
	align-items: center;
	justify-content: center;
	width: 25px;
	height: 25px;
	padding: 0;
	border: 0;
	cursor: pointer;
	background: url('../../assets/background/tuto_closeBg.webp') no-repeat center;
}
.tutorial-objective__close img {
	width: 12px;
	height: 12px;
}
.tutorial-skip {
	align-self: flex-end;
	max-width: 100%;
	margin: 0 0.5rem 0.6rem;
	color: #622914;
	font-size: 0.875rem;
}
.tutorial-skip p {
	margin: 0.25rem 0;
}
.tutorial-skip__actions {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
}
.tutorial-skip__link {
	padding: 0.3rem 0.45rem;
	border: 0;
	background: transparent;
	color: inherit;
	font: inherit;
	text-decoration: underline;
	cursor: pointer;
}
</style>
