<template>
	<section class="captured-monsters">
		<p class="title">{{ $t('missions.capture.companions.title') }}</p>
		<ul>
			<li v-for="monster in entries" :key="monster.id">
				<img
					v-if="monster.display && portraits[monster.display]"
					:src="portraits[monster.display]"
					:class="{ 'half-size': monster.halfSize }"
					alt=""
				/>
				<span class="name">{{ speciesLabel(monster.nameKey) }}</span>
				<span>{{ $t('missions.capture.companions.hp', { hp: monster.hp }) }}</span>
			</li>
		</ul>
	</section>
</template>

<script setup lang="ts">
import { computed, shallowReactive, watch } from 'vue';
import type { DinozFiche } from '@dinorpg/core/models/dinoz/dinozFiche.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { useI18n } from 'vue-i18n';

import { resolveMonsterDisplay } from '../../fight/transpileFight.js';
import { loadAnimations } from '../../utils/animations';

type Capture = NonNullable<DinozFiche['capturedMonsters']>[number];
type LegacyMonster = {
	toRawImage: (callback: (src: string) => void) => void;
	destroy: (options: { children: boolean }) => void;
};

const props = defineProps<{ monsters: readonly Capture[] }>();
const { t, te } = useI18n({ useScope: 'global' });
const entries = computed(() =>
	props.monsters.map(monster => {
		const species = Object.hasOwn(monsterList, monster.monsterId)
			? monsterList[monster.monsterId as Monster]
			: undefined;
		return {
			id: monster.id,
			hp: monster.hp,
			display: species && resolveMonsterDisplay(species.name, species.display),
			halfSize: species?.id === Monster.MINIMOUK || species?.id === Monster.MINIMOUK_2,
			nameKey: species?.name
		};
	})
);

function speciesLabel(name: string | undefined): string {
	if (name) {
		const combatLabel = `fight.monster.${name}`;
		if (te(combatLabel)) return t(combatLabel);
		const captureLabel = `missions.capture.companions.species.${name}`;
		if (te(captureLabel)) return t(captureLabel);
	}
	return t('missions.capture.companions.unknown');
}

const portraits = shallowReactive<Record<string, string>>({});
const queued = new Set<string>();
watch(
	entries,
	monsters => {
		for (const { display } of monsters) {
			if (!display || queued.has(display)) continue;
			queued.add(display);
			void loadAnimations().then(
				({ smonster }) => {
					let sprite: LegacyMonster | undefined;
					try {
						sprite = new smonster({ type: display, autoUpdate: false }) as unknown as LegacyMonster;
						sprite.toRawImage(src => {
							if (src.startsWith('data:image/')) portraits[display] = src;
							sprite?.destroy({ children: true });
						});
					} catch {
						sprite?.destroy({ children: true });
					}
				},
				// The package did not load: let a later update ask for this portrait again.
				() => queued.delete(display)
			);
		}
	},
	{ immediate: true }
);
</script>

<style lang="scss" scoped>
.captured-monsters {
	width: 100%;
	ul {
		max-height: 12rem;
		overflow-y: auto;
	}
	li {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 44px;
		padding: 0.2rem 0.5rem;
	}
	img {
		width: 44px;
		height: 44px;
		object-fit: contain;
		&.half-size {
			transform: scale(0.5);
		}
	}
	.name {
		flex: 1;
		overflow-wrap: anywhere;
	}
}
</style>
