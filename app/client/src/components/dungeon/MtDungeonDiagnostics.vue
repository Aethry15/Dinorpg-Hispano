<template>
	<div class="mt-dungeon-renderer__tools">
		<label> <input v-model="debugWalls" type="checkbox" /> Diagnostic des murs </label>
	</div>
	<div v-if="debugWalls" class="mt-dungeon-renderer__calibration">
		<label for="mt-wall-part">Ajustement temporaire des murs</label>
		<select id="mt-wall-part" v-model="selectedWallPart">
			<option v-for="part in wallParts" :key="part" :value="part">{{ part }}</option>
		</select>
		<div class="mt-dungeon-renderer__nudge">
			<button type="button" @click="emit('nudge', -1, 0)" aria-label="Décaler à gauche">←</button>
			<button type="button" @click="emit('nudge', 1, 0)" aria-label="Décaler à droite">→</button>
			<button type="button" @click="emit('nudge', 0, -1)" aria-label="Décaler vers le haut">↑</button>
			<button type="button" @click="emit('nudge', 0, 1)" aria-label="Décaler vers le bas">↓</button>
			<button type="button" @click="emit('reset')" aria-label="Réinitialiser le décalage">0</button>
		</div>
		<span
			>{{ currentWallOffset.x > 0 ? '+' : '' }}{{ currentWallOffset.x }} px / {{ currentWallOffset.y > 0 ? '+' : ''
			}}{{ currentWallOffset.y }} px</span
		>
	</div>
	<details v-if="diagnostics.length" class="mt-dungeon-renderer__diagnostics">
		<summary>{{ diagnostics.length }} limite(s) graphiques à vérifier</summary>
		<ul>
			<li v-for="message in diagnostics" :key="message">{{ message }}</li>
		</ul>
	</details>
</template>

<script setup lang="ts">
import type { MtWallPart } from '@dinorpg/core/models/dungeon/dungeon.scene.js';

defineProps<{
	currentWallOffset: { x: number; y: number };
	diagnostics: readonly string[];
}>();
const debugWalls = defineModel<boolean>('debug', { required: true });
const selectedWallPart = defineModel<MtWallPart>('part', { required: true });
const emit = defineEmits<{ nudge: [dx: number, dy: number]; reset: [] }>();
const wallParts: MtWallPart[] = [
	'front',
	'side-left',
	'side-right',
	'back',
	'corner-top-left',
	'corner-top-right',
	'corner-bottom-left',
	'corner-bottom-right'
];
</script>

<style scoped>
.mt-dungeon-renderer__tools {
	position: absolute;
	top: 3px;
	right: 4px;
	font-size: 0.65rem;
	color: #f9e3be;
	background: #211c19d9;
	padding: 2px 4px;
	border-radius: 3px;
}
.mt-dungeon-renderer__tools label {
	cursor: pointer;
}
.mt-dungeon-renderer__diagnostics {
	position: absolute;
	left: 3px;
	bottom: 3px;
	right: 3px;
	color: #f9e3be;
	background: #211c19df;
	font-size: 0.66rem;
	line-height: 1.3;
	max-height: 7rem;
	overflow: auto;
}
.mt-dungeon-renderer__diagnostics ul {
	padding-left: 1.2rem;
}
.mt-dungeon-renderer__calibration {
	position: absolute;
	top: 26px;
	right: 4px;
	z-index: 3;
	background: #211c19ef;
	color: #f9e3be;
	padding: 5px;
	font-size: 0.65rem;
	display: flex;
	flex-direction: column;
	gap: 3px;
	border-radius: 3px;
	max-width: 220px;
}
.mt-dungeon-renderer__calibration select {
	font-size: 0.72rem;
	max-width: 205px;
}
.mt-dungeon-renderer__nudge {
	display: flex;
	gap: 2px;
}
.mt-dungeon-renderer__nudge button {
	min-width: 28px;
	padding: 2px;
	cursor: pointer;
}
</style>
