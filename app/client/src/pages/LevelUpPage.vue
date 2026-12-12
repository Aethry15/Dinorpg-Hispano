<!--
  This file contains code derived from or adapted from:
  Eternaltwin DinoRPG
  Upstream file: https://gitlab.com/eternaltwin/dinorpg/dinorpg/-/blob/3a73bbc6d751e4916cc5fd2e5f23bc2cfd42fc6d/ed-ui/src/pages/LevelUp.vue
  
  Copyright in the original contributions remains with the respective
  authors and contributors.
  
  Modified by DinoRPG Remastered contributors from 2026-02-17 through 2026-06-07.
  See NOTICE.md and the Git history for provenance and modification details.
  
  SPDX-License-Identifier: AGPL-3.0-or-later
-->
<template>
	<TitleHeader
		v-if="availableSkills"
		:title="`${$t('pageTitle.levelup', { dinoz: availableSkills.name })}`"
		:header="$t(`levelup.title`, { name: availableSkills.name })"
	></TitleHeader>
	<div class="levelUp">
		<DZDisclaimer
			content="levelup.disclaimer"
			:params="{ name: availableSkills?.name, level: (availableSkills?.level ?? 0) + 1 }"
		/>
		<div class="wrapper border" v-if="availableSkills">
			<LevelUpGrid
				v-if="availableSkills.upChance && availableSkills.element"
				:grid="availableSkills.upChance"
				:element="availableSkills.element"
				:skip-animation="localStore.getSkipLevelAnimation"
				@spinOver="spinOver"
			/>
			<div class="dinozWrapper">
				<Suspense>
					<DinozAnimation :display="availableSkills.display" :life="1" />
					<template #fallback><Loading /></template>
				</Suspense>
			</div>
		</div>
		<div class="slide-bottom" :class="isSpinOver ? '' : 'hidden'" v-if="availableSkills">
			<div class="result" v-if="ElementType[availableSkills.element]">
				<span class="dinozName">{{ availableSkills.name }}</span>
				<p v-html="formatContent($t(`levelup.${(ElementType[availableSkills.element] ?? '').toLowerCase()}`))" />
				<Elements
					:fire="
						ElementType[availableSkills.element] === 'fire' ? availableSkills.nbrUpFire + 1 : availableSkills.nbrUpFire
					"
					:wood="
						ElementType[availableSkills.element] === 'wood' ? availableSkills.nbrUpWood + 1 : availableSkills.nbrUpWood
					"
					:water="
						ElementType[availableSkills.element] === 'water'
							? availableSkills.nbrUpWater + 1
							: availableSkills.nbrUpWater
					"
					:lightning="
						ElementType[availableSkills.element] === 'lightning'
							? availableSkills.nbrUpLightning + 1
							: availableSkills.nbrUpLightning
					"
					:air="
						ElementType[availableSkills.element] === 'air' ? availableSkills.nbrUpAir + 1 : availableSkills.nbrUpAir
					"
					class="elements"
				/>
				{{ $t(`levelup.helper`) }}
			</div>
			<DZButton
				class="career-button"
				v-if="availableSkills.canRelaunch"
				@click="retry()"
				v-tippy="{
					content: formatContent($t('levelup.pdc')),
					theme: 'small'
				}"
			>
				{{ $t(`skill.name.PlanDeCarriere`) }}
			</DZButton>
			<div class="select">
				<table>
					<thead>
						<tr>
							<th class="name">{{ $t('dinozPage.details.th.comp') }}</th>
							<th class="type" scope="col">{{ $t('common.type') }}</th>
							<th class="type" scope="col">{{ $t('levelup.level') }}</th>
							<th class="learn" scope="col"></th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="skill in availableSkills.learnableSkills" :key="skill.skillId">
							<Tippy
								theme="normal"
								tag="td"
								class="name"
								v-if="skillById(skill.skillId)?.type === SkillType.A || skillById(skill.skillId)?.type === SkillType.E"
							>
								<div>
									<div class="skillName">
										<img
											v-for="element in skill.element"
											:key="element"
											:src="getImgURL('elements', `elem_${elementKey(element)}`)"
											alt="elementUp"
										/>
										<p>{{ $t(`skill.name.${skillById(skill.skillId)?.name}`) }}</p>
									</div>
									<p class="desc" v-html="formatContent($t(`skill.description.${skillById(skill.skillId)?.name}`))" />
								</div>
								<template #content>
									<h1>{{ $t('skill.properties') }}</h1>
									<div class="hidden-stats">
										<p
											class="desc"
											v-html="
												formatContent(
													$t(`skill.energy`, {
														energy: skillById(skill.skillId)?.energy
													})
												)
											"
										/>
										<p
											class="desc"
											v-if="
												skillById(skill.skillId)?.priority !== undefined && skillById(skill.skillId)?.priority !== null
											"
											v-html="
												formatContent(
													$t(`skill.priority`, {
														priority: skillById(skill.skillId)?.priority
													})
												)
											"
										/>
										<p
											class="desc"
											v-if="
												skillById(skill.skillId)?.probability !== undefined &&
												skillById(skill.skillId)?.probability !== null
											"
											v-html="
												formatContent(
													$t(`skill.probability`, {
														probability: skillById(skill.skillId)?.probability
													})
												)
											"
										/>
									</div>
								</template>
							</Tippy>
							<td
								class="name"
								v-if="skillById(skill.skillId)?.type !== SkillType.A && skillById(skill.skillId)?.type !== SkillType.E"
							>
								<div>
									<div class="skillName">
										<img
											v-for="element in skill.element"
											:key="element"
											:src="getImgURL('elements', `elem_${(ElementType[element] ?? '').toLowerCase()}`)"
											alt="elementUp"
										/>
										<p>{{ $t(`skill.name.${skillById(skill.skillId)?.name}`) }}</p>
									</div>
									<p class="desc" v-html="formatContent($t(`skill.description.${skillById(skill.skillId)?.name}`))" />
								</div>
							</td>
							<Tippy theme="normal" tag="td" class="type">
								{{ skill.type }}
								<template #content>
									<h1 v-html="formatContent($t(`dinozPage.details.type.name.${skill.type}`))" />
									<p v-html="formatContent($t(`dinozPage.details.type.description.${skill.type}`))" />
								</template>
							</Tippy>
							<td class="type">
								{{ String(skill.skillId)[2] }}
							</td>
							<td class="learn">
								<DZButton @click="learnSkill(skill.skillId)" size="small" class="learnSkill">
									<img :src="getImgURL('icons', 'small_right')" alt="" />
									{{ $t('levelup.learn') }}
								</DZButton>
							</td>
						</tr>
						<template v-if="availableSkills.unlockableSkills">
							<tr v-if="availableSkills.unlockableSkills.length > 0" @click="unlockSkill()">
								<td class="name unlockable" colspan="4">
									<div class="skillName">
										<img :src="getImgURL('icons', 'small_right')" alt="right" />
										{{ $t('levelup.unlockSkills', { count: availableSkills.unlockableSkills.length }) }}
										<Tippy tag="img" :src="getImgURL('icons', `help${getLanguage()}`)" theme="normal" class="help">
											<template #content>
												<h1 v-html="formatContent($t(`levelup.helperUnlock.title`))" />
												<p v-html="formatContent($t(`levelup.helperUnlock.description`))" />
											</template>
										</Tippy>
									</div>
									<ul class="unlock">
										<Tippy
											tag="li"
											theme="small"
											v-for="(skill, index) in (availableSkills as DinozSkillOwnAndUnlockable).unlockableSkills"
											:key="index"
										>
											<img
												v-for="element in skill.element"
												:key="element"
												:src="getImgURL('elements', `elem_${(ElementType[element] ?? '').toLowerCase()}`)"
												alt="elementUp"
											/>
											{{ $t(`skill.name.${skillById(skill.skillId)?.name}`) }}
											<template #content>
												{{ $t(`levelup.unlock`) }}
											</template>
										</Tippy>
									</ul>
								</td>
							</tr>
						</template>
					</tbody>
				</table>
			</div>
			<SkillTree v-if="userStore.canAccessSkillsPage" :type="availableSkills.element" :dinoz-skills="dinoz?.skills" />
		</div>
	</div>
</template>

<script lang="ts">
import { defineAsyncComponent, defineComponent } from 'vue';
import { LevelService } from '../services/level.service.js';
import { errorHandler } from '../utils/errorHandler.js';
import type { DinozSkillOwnAndUnlockable } from '@dinorpg/core/models/skills/dinozSkillOwnAndUnlockable.js';
import { dinozPlacement } from '../constants/dinozPlacement.js';
import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { userStore } from '../store/userStore.js';
import { dinozStore } from '../store/dinozStore.js';
import LevelUpGrid from '../components/dinoz/LevelUpGrid.vue';
import TitleHeader from '../components/utils/TitleHeader.vue';
import Elements from '../components/dinoz/Elements.vue';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';
import { SkillType } from '@dinorpg/core/models/enums/SkillType.js';
import DZDisclaimer from '../components/utils/DZDisclaimer.vue';
import DZButton from '../components/utils/DZButton.vue';
import SkillTree from '../components/dinoz/SkillTree.vue';
import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import { localStore } from '../store/localStore.js';

export default defineComponent({
	name: 'LevelUp',
	components: {
		DZDisclaimer,
		LevelUpGrid,
		TitleHeader,
		Elements,
		DinozAnimation: defineAsyncComponent(() => import('../components/dinoz/DinozAnimation.vue')),
		DZButton,
		SkillTree
	},
	data() {
		return {
			dinozStore: dinozStore(),
			userStore: userStore(),
			availableSkills: null as DinozSkillOwnAndUnlockable | null,
			tryNumber: 1 as number,
			skillList,
			SkillType,
			ElementType: ElementType,
			isSpinOver: false as boolean,
			position: dinozPlacement,
			dinoz: undefined as DinozFiche | undefined,
			localStore: localStore()
		};
	},
	props: {
		id: { type: String, required: true },
		event: {
			type: String,
			required: false,
			default: null
		},
		eventId: {
			type: String,
			required: false,
			default: null
		}
	},
	methods: {
		elementKey(element?: number | null): string | null {
			if (element == null) return null;
			const key = ElementType[element];
			return typeof key === 'string' ? key.toLowerCase() : null;
		},
		skillById(id: number) {
			return (skillList as any)[id] as (typeof skillList)[Skill] | undefined;
		},
		spinOver(): void {
			this.isSpinOver = true;
		},
		async learnSkill(skillId: number): Promise<void> {
			try {
				const prompt = await this.$confirm({
					message: this.$t('levelup.confirmSkill', {
						skill: this.$t(`skill.name.${skillList[skillId as Skill].name}`),
						level: (this.availableSkills?.level ?? 0) + 1
					}),
					header: this.$t('popup.attention'),
					acceptLabel: this.$t('popup.accept'),
					rejectLabel: this.$t('popup.reject'),
					icon: 'pi pi-trash'
				});
				if (prompt) {
					const skillIdList: Array<number> = [skillId];
					await this.learnSkillAndSetStore(skillIdList);
				}
			} catch (error) {
				console.error(error);
			}
		},
		async unlockSkill(): Promise<void> {
			if (!this.availableSkills || !this.availableSkills.unlockableSkills) {
				console.warn(`No skills to unlock`);
				return;
			}
			try {
				const prompt = await this.$confirm({
					message: this.$t('levelup.confirmUnlock', { quantity: this.availableSkills.unlockableSkills.length }),
					header: this.$t('popup.attention'),
					acceptLabel: this.$t('popup.accept'),
					rejectLabel: this.$t('popup.reject'),
					icon: 'pi pi-trash'
				});
				if (prompt) {
					const skillIdList: Array<number> = this.availableSkills.unlockableSkills.map(skill => skill.skillId);
					this.learnSkillAndSetStore(skillIdList);
				}
			} catch (error) {
				console.error(error);
			}
		},
		async learnSkillAndSetStore(skillIdList: Array<number>): Promise<void> {
			const dinozId: number = +this.id;
			try {
				const level = await LevelService.learnSkill(dinozId, skillIdList, this.tryNumber);
				if (level.discoveredSkill) {
					this.userStore.addDiscoveredSkills([level.discoveredSkill]);
				}
				this.$router.push({ name: 'DinozPage', params: { id: dinozId } });
			} catch (err) {
				errorHandler.handle(err, this.$toast);
				return;
			}
		},
		retry(): void {
			this.isSpinOver = false;
			this.availableSkills = null;
			this.tryNumber = this.tryNumber === 1 ? 2 : 1;
			this.getLearnableSkills(+this.id, this.tryNumber);
		},
		async getLearnableSkills(dinozId: number, tryNumber: number): Promise<void> {
			try {
				this.availableSkills = await LevelService.levelUp(dinozId, tryNumber.toString());
			} catch (err) {
				errorHandler.handle(err, this.$toast);
				return;
			}
		},
		getLanguage() {
			return this.$i18n.locale.toLocaleUpperCase();
		}
	},
	async created(): Promise<void> {
		await this.getLearnableSkills(+this.id, 1);
		this.dinoz = this.dinozStore.getDinoz(+this.id);
	}
});
</script>

<style lang="scss" scoped>
.levelUp {
	--level-gap: 8px;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--level-gap);
	padding-inline: 6px;
	min-width: 0;
}
.levelUp > .disclaimer {
	box-sizing: border-box;
	width: 100%;
	margin: 0;
}
.border {
	border: 1px solid #874b2e;
	outline: 3px solid #f1c98e;
}
.wrapper {
	display: grid;
	grid-template-columns: auto minmax(0, 1fr);
	width: min(100%, 362px);
	color: #fce3bc;
	background-color: #854b25;
}
.dinozWrapper {
	display: grid;
	place-items: center;
	min-width: 0;
	background-color: #d99b73;

	:deep(img) {
		max-width: 100%;
		height: auto;
	}
}

@keyframes bounce-in-top {
	0% {
		transform: translateY(-200px);
		animation-timing-function: ease-in;
		opacity: 0;
	}
	38% {
		transform: translateY(0);
		animation-timing-function: ease-out;
		opacity: 1;
	}
	55% {
		transform: translateY(-65px);
		animation-timing-function: ease-in;
		opacity: 60%;
	}
	72% {
		transform: translateY(0);
		animation-timing-function: ease-out;
		opacity: 1;
	}
	81% {
		transform: translateY(-28px);
		animation-timing-function: ease-in;
		opacity: 80%;
	}
	90% {
		transform: translateY(0);
		animation-timing-function: ease-out;
		opacity: 92%;
	}
	95% {
		transform: translateY(-8px);
		-webkit-animation-timing-function: ease-in;
		animation-timing-function: ease-in;
		opacity: 96%;
	}
	100% {
		transform: translateY(0);
		animation-timing-function: ease-out;
		opacity: 1;
	}
}

.slide-bottom {
	animation: bounce-in-top 1.1s 1s both ease-in-out;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--level-gap);
	width: 100%;
	min-width: 0;
}
.hidden {
	display: none;
}
.result {
	box-sizing: border-box;
	width: min(100%, 32rem);
	display: grid;
	justify-items: center;
	gap: 3px;
	color: #fce3bc;
	text-align: center;
	background-color: #bc683c;
	border-radius: 6px;
	font-size: 0.875rem;
	line-height: 1.25;
	padding: 6px 10px;

	p {
		margin: 0;
	}

	.dinozName {
		font-weight: bold;
		overflow-wrap: anywhere;
	}

	.elements {
		width: fit-content;
		max-width: 100%;
		gap: 2px 6px;
		justify-content: center;
	}
}

.select {
	width: 100%;
	min-width: 0;

	table {
		width: 100%;
		border: 2px solid #bc683c;
		background-color: #ecbd84;
		border-collapse: separate;
		border-spacing: 1px;
	}

	th {
		padding: 4px 5px;
		color: #fffdba;
		font-size: 0.75rem;
		line-height: 1.2;
		text-transform: uppercase;
		text-shadow: 1px 1px #356847;
		text-align: left;
		border: 1px solid #356847;
		background: #356847 url('../assets/background/table_header.webp') left bottom;
	}

	td {
		padding: 3px 5px;
		font-size: 0.8125rem;
		line-height: 1.25;
		vertical-align: middle;
		color: #710;
		background: #f3ca92 url('../assets/background/table_cell.webp') no-repeat;
		border: 1px solid #c88f44;
	}

	.type,
	.learn {
		width: 1%;
		white-space: nowrap;
		text-align: center;
	}

	.learnSkill {
		margin: 0;
		width: auto;
		min-width: 4.25rem;
	}

	.name {
		overflow-wrap: anywhere;
	}

	.unlockable {
		cursor: pointer;

		&:hover {
			outline: 1px solid #9a4029;
		}
	}
}
.skillName {
	display: flex;
	align-items: center;
	gap: 4px;
	text-align: left;
	font-weight: bold;

	img {
		flex: none;
	}

	p {
		margin: 0;
	}
}
.desc {
	margin: 2px 0 0;
	font-style: italic;
}
.help {
	border: 1px solid #bc683c;
	cursor: help;
}
:deep(.hidden-stats) {
	display: flex;
	flex-wrap: wrap;
	gap: 5px;
}
.unlock {
	display: flex;
	flex-wrap: wrap;
	gap: 4px 8px;
	list-style: none;
	margin: 4px 0 0;
	padding: 0;

	li {
		display: flex;
		align-items: center;
		gap: 3px;
	}
}
@media (max-width: 410px) {
	.select th,
	.select td {
		padding-inline: 3px;
	}
}
</style>
