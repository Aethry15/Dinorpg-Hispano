import { defineStore } from 'pinia';

import { type TutorialClientEvent, type TutorialResponse, TutorialService } from '../services/tutorial.service';

export const useTutorialStore = defineStore('tutorial', {
	state: () => ({
		tutorial: null as TutorialResponse | null,
		hidden: false
	}),
	getters: {
		currentObjective(state) {
			return state.tutorial?.objective ?? null;
		},
		isVisible(state) {
			return !state.hidden && !state.tutorial?.completed && state.tutorial?.objective?.begin.visible !== false;
		}
	},
	actions: {
		async load() {
			const tutorial = await TutorialService.getCurrent();
			this.updateProgress(tutorial);
		},
		async skip() {
			this.updateProgress(await TutorialService.skip());
		},
		async sendEvent(event: TutorialClientEvent) {
			const previousProgression = this.tutorial?.progression ?? null;
			const tutorial = await TutorialService.sendEvent(event);
			this.updateProgress(tutorial);
			/*
			 * Si un nouvel objectif vient d'être débloqué,
			 * on réaffiche son bandeau même si le joueur avait
			 * fermé manuellement l'objectif précédent.
			 */
			if (this.tutorial && this.tutorial.progression !== previousProgression) {
				this.hidden = false;
			}
			return this.tutorial;
		},
		updateProgress(tutorial: TutorialResponse | null) {
			if (this.tutorial?.completed && tutorial && !tutorial.completed) return;
			this.tutorial = tutorial;
		},
		hide() {
			this.hidden = true;
		},
		show() {
			this.hidden = false;
		}
	}
});
