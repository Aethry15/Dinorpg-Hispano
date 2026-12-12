<template>
	<section class="mt-dungeon-renderer" :aria-label="$t('dungeon.exploration')">
		<div
			ref="mount"
			class="mt-dungeon-renderer__stage"
			role="img"
			:aria-label="$t('dungeon.viewLabel')"
			:aria-busy="actorsLoading"
		/>
		<div v-if="viewLoadFailed" class="mt-dungeon-renderer__notice" role="alert">
			<p>{{ $t('dungeon.viewLoadFailed') }}</p>
			<button type="button" :disabled="retrying" @click="retryView">{{ $t('dungeon.refreshView') }}</button>
		</div>
		<DevelopmentDiagnostics
			v-if="DevelopmentDiagnostics"
			v-model:debug="debugWalls"
			v-model:part="selectedWallPart"
			:current-wall-offset="currentWallOffset"
			:diagnostics="diagnostics"
			@nudge="nudgeWall"
			@reset="resetWall"
		/>
	</section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import type { MtWallPart } from '@dinorpg/core/models/dungeon/dungeon.scene.js';

import { AnimatedSprite, Application, Assets, BlurFilter, Container, Graphics, Sprite, Texture } from 'pixi.js';

import { createMtSpritePlan, type MtRandomFrameSource } from './mtOriginalSpriteCatalog.js';
import { placeMtDungeonItem } from './mtDungeonItemPlacement.js';

import { mtWallBounds, placeMtWall } from './mtDungeonWallPlacement.js';
import { composeMtTerrainBitmap, isMtTerrainDraw, type MtTerrainDraw } from './mtDungeonTerrainEffects.js';
import { MT_DUNGEON_MASK_URL, mtDungeonMaskAlpha, mtDungeonMaskTint } from './mtDungeonMask.js';
import {
	MT_ORIGINAL_FOG_BLUR_PX,
	MT_ORIGINAL_FOG_BLUR_QUALITY,
	MT_ORIGINAL_FOG_URLS,
	mtOriginalFogSprites
} from './mtDungeonOriginalFog.js';

import { loadMtDungeonActorFrames } from './mtDungeonActorFrames.js';
import {
	loadMtDungeonGuardianFrames,
	mtRegisteredGuardianGraphic,
	mtRegisteredGuardianPlacement
} from './mtDungeonGuardianFrames.js';
import type { MtDungeonGuardianVisual, MtDungeonRenderScene } from '../../services/mtDungeon.service.js';

import { MT_DUNGEON_VIEW_SIZE, mtDungeonResolution } from './mtDungeonResolution.js';
import { easeMtCameraOffset, mtCameraShift, type MtCameraViewport } from './mtDungeonCamera.js';

export interface MtDungeonActor {
	id: number;
	display: string;
	/** Absolute MT map cell, never coordinates from a client movement request. */
	x: number;
	y: number;
}

const props = defineProps<{
	scene: MtDungeonRenderScene;
	/** Identifies a stage to prevent camera pans between different maps. */
	stageKey?: string;
	actors?: readonly MtDungeonActor[];
	guardians?: readonly MtDungeonGuardianVisual[];
	facingRight?: boolean;
	frameFor?: MtRandomFrameSource;
	assetBase?: string;
	showUnverifiedSameNameOverlays?: boolean;
	/** Original MT skin.mask percentage for the stage-fixed vignette. */
}>();

const mount = ref<HTMLDivElement | null>(null);

let resizeObserver: ResizeObserver | undefined;
let ratioQuery: MediaQueryList | undefined;

function backingResolution(): number {
	return mtDungeonResolution(mount.value?.clientWidth ?? 0, window.devicePixelRatio, window.visualViewport?.scale);
}

function resizeBackingBuffer(): void {
	const renderer = app?.renderer;
	const resolution = backingResolution();
	if (renderer && renderer.resolution !== resolution)
		renderer.resize(MT_DUNGEON_VIEW_SIZE, MT_DUNGEON_VIEW_SIZE, resolution);
}

function watchPixelRatio(): void {
	ratioQuery?.removeEventListener('change', watchPixelRatio);
	ratioQuery = window.matchMedia?.('(resolution: ' + window.devicePixelRatio + 'dppx)');
	ratioQuery?.addEventListener('change', watchPixelRatio);
	resizeBackingBuffer();
}

const debugWalls = ref(false);

const selectedWallPart = ref<MtWallPart>('side-left');

// Visually measured corrections only. This does not change MT map data or collision.

const wallOffsets = ref<Partial<Record<MtWallPart, { x: number; y: number }>>>({});

const calibrationVersion = ref(0);

const currentWallOffset = computed(() => wallOffsets.value[selectedWallPart.value] ?? { x: 0, y: 0 });

function nudgeWall(dx: number, dy: number): void {
	const current = currentWallOffset.value;
	wallOffsets.value = {
		...wallOffsets.value,
		[selectedWallPart.value]: {
			x: Math.max(-20, Math.min(20, current.x + dx)),
			y: Math.max(-20, Math.min(20, current.y + dy))
		}
	};
	calibrationVersion.value++;
}

function resetWall(): void {
	wallOffsets.value = { ...wallOffsets.value, [selectedWallPart.value]: { x: 0, y: 0 } };
	calibrationVersion.value++;
}

const DevelopmentDiagnostics = import.meta.env.DEV
	? defineAsyncComponent(() => import('./MtDungeonDiagnostics.vue'))
	: null;
const viewLoadFailed = ref(false);
const retrying = ref(false);

const diagnostics = ref<string[]>([]);

let app: Application | null = null;

let disposed = false;

let generation = 0;

let ground: Container;

/** Dynamic Pixi CanvasSource, owned by this renderer (never an Assets texture). */
let mtTerrainTexture: Texture | null = null;

let northernWalls: Container;

let items: Container;

let actorsLayer: Container;

let nearWalls: Container;

let fogLayer: Container;

/** Separate screen-space overlay: does not scroll with worldLayer. */
let originalMask: Sprite | null = null;

let diagnosticsLayer: Container | undefined;

/** Holds all world layers. One offset lets the camera move without disturbing depth ordering. */

let worldLayer: Container;

let renderedViewport: MtCameraViewport | null = null;

let renderedScene: MtDungeonRenderScene | null = null;

const textures = new Map<string, Texture>();

interface ActorState {
	visual: Container;
	/** Avoid applying an asynchronous result to a removed or replaced actor. */
	stillLoading: boolean;
	animationLoading: boolean;
	code: string;
	x: number;
	y: number;
	startX: number;
	startY: number;
	targetX: number;
	targetY: number;
	progress: number;
}

const actorNodes = new Map<number, ActorState>();
const actorsLoading = ref(false);
const guardianNodes = new Set<AnimatedSprite>();
/** Walls in the foreground share one Y-sorted container with actors. */
const sortedWallNodes = new Set<Sprite>();

function clearSortedWalls(): void {
	for (const wall of sortedWallNodes) {
		wall.parent?.removeChild(wall);
		wall.destroy();
	}
	sortedWallNodes.clear();
}

function clear(layer: Container): void {
	for (const child of layer.removeChildren()) child.destroy({ children: true });
}

function palette(color: number): number {
	return color & 0xffffff;
}

/** A native PixiJS 8 placeholder. No legacy Pixi display object goes on the stage. */
function createPlaceholder(): Graphics {
	return new Graphics().circle(0, -10, 10).fill({ color: 0xf8dc96 });
}

/**
 * Turn independently rasterized legacy sdino frames into native PixiJS 8
 * AnimatedSprite textures. Never add an @eternaltwin/dinorpg_animations
 * display object to the PixiJS 8 scene: its transform API is incompatible.
 */
function updateActorLoading(): void {
	actorsLoading.value = [...actorNodes.values()].some(state => state.stillLoading && state.visual instanceof Graphics);
}

function loadActorVisual(id: number, state: ActorState, animated: boolean): void {
	const loading = animated ? 'animationLoading' : 'stillLoading';
	if (!state.code || state[loading] || disposed || state.visual instanceof AnimatedSprite) return;
	state[loading] = true;
	void loadMtDungeonActorFrames(state.code, animated)
		.then(frames => {
			if (disposed || !app || actorNodes.get(id) !== state) return;
			if (!animated && state.visual instanceof AnimatedSprite) return;
			const visual = animated ? new AnimatedSprite([...frames]) : new Sprite(frames[0]);
			visual.anchor.set(0.5, 0.75);
			visual.width = 70;
			visual.height = 70;
			visual.scale.x = props.facingRight === false ? -Math.abs(visual.scale.x) : Math.abs(visual.scale.x);
			visual.position.set(state.x, state.y);
			visual.zIndex = state.visual.zIndex;
			actorsLayer.removeChild(state.visual);
			state.visual.destroy({ children: true });
			state.visual = visual;
			actorsLayer.addChild(visual);
			updateActorLoading();
			if (visual instanceof AnimatedSprite) {
				visual.animationSpeed = 0.35;
				visual.loop = true;
				if (state.progress < 1) visual.play();
				else visual.gotoAndStop(0);
			}
		})
		.catch(error => {
			if (disposed || actorNodes.get(id) !== state) return;
			if (import.meta.env.DEV) {
				diagnostics.value = [
					...diagnostics.value.filter(message => !message.startsWith(`Dinoz ${id} :`)),
					`Dinoz ${id} : images d’animation indisponibles (${String(error)}). Repère affiché.`
				];
			}
		})
		.finally(() => {
			state[loading] = false;
			if (!disposed) updateActorLoading();
		});
}

function syncActors(snap = false): void {
	if (!app) return;
	const scene = props.scene;
	const latest = new Set<number>();
	for (const actor of props.actors ?? []) {
		if (!Number.isInteger(actor.x) || !Number.isInteger(actor.y)) continue;
		latest.add(actor.id);
		const x = (actor.x - scene.viewport.ix + 0.5) * 40;
		const y = (actor.y - scene.viewport.iy + 0.7) * 40;
		let state = actorNodes.get(actor.id);
		if (state && state.code !== actor.display) {
			actorsLayer.removeChild(state.visual);
			state.visual.destroy({ children: true });
			actorNodes.delete(actor.id);
			state = undefined;
		}
		if (!state) {
			const visual = createPlaceholder();
			actorsLayer.addChild(visual);
			visual.position.set(x, y);
			state = {
				visual,
				stillLoading: false,
				animationLoading: false,
				code: actor.display,
				x,
				y,
				startX: x,
				startY: y,
				targetX: x,
				targetY: y,
				progress: 1
			};
			actorNodes.set(actor.id, state);
		} else if (state.targetX !== x || state.targetY !== y) {
			// Never interpolate across a different map, layer or a server resync.
			const distance = Math.hypot(state.x - x, state.y - y);
			const instant = snap || distance > 90;
			state.startX = instant ? x : state.x;
			state.startY = instant ? y : state.y;
			state.targetX = x;
			state.targetY = y;
			state.progress = instant ? 1 : 0;
			if (state.progress === 1) {
				state.x = x;
				state.y = y;
				state.visual.position.set(x, y);
			} else if (state.visual instanceof AnimatedSprite) state.visual.play();
			else loadActorVisual(actor.id, state, true);
		}
		// Closer Dinoz are painted above more distant group members.
		state.visual.zIndex = actor.y;
		if (state.visual instanceof Graphics) loadActorVisual(actor.id, state, false);
		// Facing is cosmetic and comes from an accepted move in the parent page.
		if (state.visual instanceof Sprite || state.visual instanceof AnimatedSprite)
			state.visual.scale.x =
				props.facingRight === false ? -Math.abs(state.visual.scale.x) : Math.abs(state.visual.scale.x);
	}
	for (const [id, state] of actorNodes) {
		if (latest.has(id)) continue;
		actorsLayer.removeChild(state.visual);
		state.visual.destroy({ children: true });
		actorNodes.delete(id);
	}
	updateActorLoading();
}

function animate(deltaMS: number): void {
	if (worldLayer) {
		worldLayer.position.set(
			easeMtCameraOffset(worldLayer.position.x, deltaMS),
			easeMtCameraOffset(worldLayer.position.y, deltaMS)
		);
	}
	for (const state of actorNodes.values()) {
		if (state.progress >= 1) continue;
		state.progress = Math.min(1, state.progress + deltaMS / 220);
		const k = state.progress * state.progress * (3 - 2 * state.progress);
		state.x = state.startX + (state.targetX - state.startX) * k;
		state.y = state.startY + (state.targetY - state.startY) * k;
		state.visual.position.set(state.x, state.y);
		if (state.progress === 1 && state.visual instanceof AnimatedSprite) state.visual.gotoAndStop(0);
	}
}

/** Sprite is drawn at its own PNG native size; only the anchor is reconstructed. */
function paintSprite(
	sprite: ReturnType<typeof createMtSpritePlan>['sprites'][number],
	scene: MtDungeonRenderScene
): void {
	const texture = textures.get(sprite.url);
	if (!texture) return;
	const originX = scene.viewport.ix * 40;
	const originY = scene.viewport.iy * 40;
	const visual = new Sprite(texture);
	visual.roundPixels = true;
	if (sprite.label.startsWith('wall:')) {
		const part = sprite.label.slice('wall:'.length);
		// Resolve by original Flash registration, not by PNG top-left dimensions.
		const wall = scene.walls.find(
			w => w.part === part && w.x * 40 + w.offsetX === sprite.x && w.y * 40 + w.offsetY === sprite.y
		);
		if (!wall) {
			visual.destroy();
			return;
		}
		const position = placeMtWall(wall.part, wall.x, wall.y, 40, wallOffsets.value[wall.part]);
		visual.anchor.set(position.anchorX, position.anchorY);
		visual.scale.x = position.flipX ? -1 : 1;
		visual.position.set(position.x - originX, position.y - originY);
		if (position.plane === 'behind-actors') {
			northernWalls.addChild(visual);
		} else {
			visual.zIndex = wall.part === 'back' ? wall.y - 0.25 : wall.y + 0.5;
			actorsLayer.addChild(visual);
			sortedWallNodes.add(visual);
		}
		if (import.meta.env.DEV && debugWalls.value && diagnosticsLayer) {
			const bounds = mtWallBounds(position, texture.width, texture.height);
			const color = position.plane === 'behind-actors' ? 0x65bafe : 0xffac57;
			const marker = new Graphics()
				.rect(bounds.x - originX, bounds.y - originY, bounds.width, bounds.height)
				.stroke({ width: 1, color, alpha: 0.9 })
				.circle(position.x - originX, position.y - originY, 2)
				.fill({ color });
			diagnosticsLayer.addChild(marker);
		}
	} else if (sprite.label.startsWith('item:')) {
		// Unlike ground tiles, MT items are centered on the logical cell.
		// Compute placement from the *actual* source PNG, not an item label.
		const placement = placeMtDungeonItem(sprite.file, sprite.x, sprite.y, texture.width, texture.height);
		if (placement) {
			visual.anchor.set(placement.anchorX, placement.anchorY);
			visual.scale.set(placement.scale);
			visual.position.set(placement.x - originX, placement.y - originY);
		} else {
			// No fabricated artwork for unsupported original Flash frames.
			visual.position.set(sprite.x - originX, sprite.y - originY);
		}
		if (sprite.file === 'item_heal.png') {
			const zone = scene.features.find(
				feature => feature.kind === 'heal' && feature.x * 40 === sprite.x && feature.y * 40 === sprite.y
			);
			if (zone?.kind === 'heal' && zone.consumed) {
				// Inactive zone: the original recovered texture, now darkened.
				visual.tint = 0x53644b;
				visual.alpha = 0.64;
			}
		}
		items.addChild(visual);
	} else {
		// Ground and overground remain at their original top-left coordinates.
		visual.position.set(sprite.x - originX, sprite.y - originY);
		ground.addChild(visual);
	}
}

/** Monsters share the sortable actor plane with the Dinoz. Never use PixiJS 7 nodes. */
function clearGuardianNodes(): void {
	for (const visual of guardianNodes) {
		visual.stop();
		actorsLayer.removeChild(visual);
		visual.destroy();
	}
	guardianNodes.clear();
}

function paintGuardians(scene: MtDungeonRenderScene, ticket: number): void {
	for (const guardian of props.guardians ?? []) {
		if (!Number.isInteger(guardian.x) || !Number.isInteger(guardian.y)) continue;
		const registered = mtRegisteredGuardianGraphic(guardian.gfx, props.stageKey);
		const x = (guardian.x - scene.viewport.ix + 0.5) * 40;
		const y = (guardian.y - scene.viewport.iy + 0.8) * 40;
		void loadMtDungeonGuardianFrames(guardian.gfx, props.stageKey)
			.then(frames => {
				if (disposed || !app || ticket !== generation || !frames.length) return;
				const visual = new AnimatedSprite([...frames]);
				// Exported smonster frames may be larger than their nominal 72px canvas.
				// Fit using the largest frame so the animation never changes size.
				const frameWidth = Math.max(...frames.map(frame => frame.width));
				const frameHeight = Math.max(...frames.map(frame => frame.height));
				if (!Number.isFinite(frameWidth) || !Number.isFinite(frameHeight) || frameWidth <= 0 || frameHeight <= 0) {
					visual.destroy();
					return;
				}
				if (import.meta.env.DEV) {
					console.log('Gardien MT :', {
						gfx: guardian.gfx,
						x: guardian.x,
						y: guardian.y,
						frameWidth,
						frameHeight
					});
				}
				if (registered) {
					const placement = mtRegisteredGuardianPlacement(
						registered,
						guardian,
						scene.viewport,
						props.actors?.[0]?.x,
						props.facingRight !== false
					);
					visual.anchor.set(placement.anchorX, placement.anchorY);
					visual.scale.set(placement.scaleX, placement.scaleY);
					visual.position.set(placement.x, placement.y);
					visual.animationSpeed = placement.animationSpeed;
				} else {
					visual.anchor.set(0.5, 1);
					visual.scale.set(Math.min(1, (40 * 1.05) / frameWidth, (40 * 1.25) / frameHeight));
					visual.position.set(x, y);
					visual.animationSpeed = 0.2;
				}
				visual.zIndex = guardian.y;
				visual.loop = true;
				actorsLayer.addChild(visual);
				guardianNodes.add(visual);
				visual.play();
			})
			.catch(error => {
				if (disposed || ticket !== generation) return;
				if (import.meta.env.DEV) {
					diagnostics.value = [
						...diagnostics.value,
						`Monstre MT ${guardian.gfx} : chargement impossible (${String(error)})`
					];
				}
			});
	}
}

function paintFog(scene: MtDungeonRenderScene): void {
	// Original Motion Twin fog sprites: gfx.swf / DefineSprite 404.
	// Compose the tinted alpha shapes first, then blur the whole fog plane once.
	// No artificial global atmosphere layer or client-side discovery.
	fogLayer.filters = [];
	if (!scene.fog.length) return;
	for (const placement of mtOriginalFogSprites(scene)) {
		const texture = textures.get(MT_ORIGINAL_FOG_URLS[placement.frame]);
		if (!texture) continue;
		const sprite = new Sprite(texture);
		sprite.position.set(placement.x, placement.y);
		sprite.tint = palette(scene.fogColor);
		fogLayer.addChild(sprite);
	}
	if (fogLayer.children.length) {
		fogLayer.filters = [new BlurFilter({ strength: MT_ORIGINAL_FOG_BLUR_PX, quality: MT_ORIGINAL_FOG_BLUR_QUALITY })];
	}
}

/** Original gfx.swf mask (symbol 49) overlays the scene but not HTML controls. */
function paintMtDungeonOriginalMask(scene: MtDungeonRenderScene): void {
	if (!app) return;
	const opacity = mtDungeonMaskAlpha(scene.fogMask);
	const texture = textures.get(MT_DUNGEON_MASK_URL);
	if (opacity <= 0 || !texture) {
		if (originalMask) originalMask.visible = false;
		return;
	}
	if (!originalMask) {
		originalMask = new Sprite(texture);
		originalMask.position.set(0, 0);
		// View.hx: mask is attached to the root depth manager, NOT levelMC.
		app.stage.addChild(originalMask);
	}
	originalMask.tint = mtDungeonMaskTint(scene.fogColor);
	originalMask.alpha = opacity;
	originalMask.visible = true;
}

/** Rasterize native PNG floor and overlay before post-processing. */
function mtCompositeTerrain(
	plan: ReturnType<typeof createMtSpritePlan>,
	scene: MtDungeonRenderScene
): ReturnType<typeof composeMtTerrainBitmap> {
	const terrain = plan.sprites.filter(sprite => isMtTerrainDraw(sprite.label));
	const images: MtTerrainDraw[] = [];
	for (const sprite of terrain) {
		const resource = textures.get(sprite.url)?.source.resource;
		if (!resource) return null;
		images.push({ label: sprite.label, x: sprite.x, y: sprite.y, image: resource as CanvasImageSource });
	}
	return composeMtTerrainBitmap(images, scene.viewport);
}

async function repaint(): Promise<void> {
	const ticket = ++generation;
	if (!app || disposed) return;
	const scene = props.scene;
	const plan = createMtSpritePlan(scene, {
		assetBase: props.assetBase,
		frameFor: props.frameFor,
		showUnverifiedSameNameOverlays: props.showUnverifiedSameNameOverlays
	});
	// Load the SWF-derived fog frames together with the already required MT sprites.
	const paths = [
		...new Set([
			...plan.sprites.map(sprite => sprite.url),
			...(scene.fog.length ? MT_ORIGINAL_FOG_URLS : []),
			...(scene.fogMask > 0 ? [MT_DUNGEON_MASK_URL] : [])
		])
	];
	const fetched = await Promise.allSettled(
		paths.map(async path => {
			if (!textures.has(path)) textures.set(path, await Assets.load<Texture>(path));
		})
	);
	if (!app || disposed || ticket !== generation) return;
	const missingTextures = fetched.some(result => result.status === 'rejected');
	if (import.meta.env.DEV) {
		const errors = new Set(
			plan.unresolved.filter(message => !message.startsWith('Brouillard original fog + BlurFilter'))
		);
		fetched.forEach((result, index) => {
			if (result.status === 'rejected') errors.add(`PNG inaccessible : ${paths[index]}`);
		});
		diagnostics.value = [...errors];
	}
	const viewport: MtCameraViewport = {
		ix: scene.viewport.ix,
		iy: scene.viewport.iy,
		level: scene.level,
		mapId: props.stageKey ?? ''
	};
	const shift = mtCameraShift(renderedViewport, viewport, {
		x: worldLayer.position.x,
		y: worldLayer.position.y
	});
	if (shift.deltaX || shift.deltaY) {
		// Every actor is still expressed in the OLD viewport coordinates.
		// Rebase both its interpolated position and its target to the new origin
		// before placing the camera at the matching compensating offset.
		for (const state of actorNodes.values()) {
			state.x -= shift.deltaX;
			state.y -= shift.deltaY;
			state.startX -= shift.deltaX;
			state.startY -= shift.deltaY;
			state.targetX -= shift.deltaX;
			state.targetY -= shift.deltaY;
			state.visual.position.set(state.x, state.y);
		}
	}
	worldLayer.position.set(shift.offsetX, shift.offsetY);
	// A failed Canvas2D or unsupported ImageSource must retain the old Pixi tiles.
	const composedTerrain = mtCompositeTerrain(plan, scene);
	let nextTerrainTexture: Texture | null = null;
	if (composedTerrain) {
		try {
			nextTerrainTexture = Texture.from(composedTerrain.canvas);
		} catch {
			// Preserve original tile renderer as a safe fallback.
		}
	}
	clearGuardianNodes();
	clearSortedWalls();
	for (const layer of [ground, northernWalls, items, nearWalls, fogLayer]) clear(layer);
	if (import.meta.env.DEV && diagnosticsLayer) clear(diagnosticsLayer);
	mtTerrainTexture?.destroy(true);
	mtTerrainTexture = nextTerrainTexture;
	app.renderer.background.color = palette(scene.fogColor);
	for (const sprite of plan.sprites) {
		if (mtTerrainTexture && isMtTerrainDraw(sprite.label)) continue;
		paintSprite(sprite, scene);
	}
	if (mtTerrainTexture && composedTerrain) {
		const visual = new Sprite(mtTerrainTexture);
		visual.position.set(composedTerrain.x, composedTerrain.y);
		ground.addChild(visual);
	}
	paintFog(scene);
	paintMtDungeonOriginalMask(scene);
	viewLoadFailed.value = missingTextures;
	renderedViewport = viewport;
	renderedScene = scene;
	syncActors(shift.snap);
	paintGuardians(scene, ticket);
}

async function setup(): Promise<void> {
	const created = new Application();
	try {
		await created.init({
			width: MT_DUNGEON_VIEW_SIZE,
			height: MT_DUNGEON_VIEW_SIZE,
			antialias: false,
			resolution: backingResolution(),
			background: 0x3d3325
		});
		if (disposed || !mount.value) {
			created.destroy(true);
			return;
		}
		app = created;
		mount.value.appendChild(created.canvas);
		resizeBackingBuffer();
		worldLayer = new Container();
		ground = new Container();
		northernWalls = new Container();
		items = new Container();
		actorsLayer = new Container();
		actorsLayer.sortableChildren = true;
		nearWalls = new Container();
		fogLayer = new Container();
		worldLayer.addChild(ground, items, northernWalls, actorsLayer, nearWalls, fogLayer);
		if (import.meta.env.DEV) {
			diagnosticsLayer = new Container();
			worldLayer.addChild(diagnosticsLayer);
		}
		created.stage.addChild(worldLayer);
		created.ticker.add(ticker => animate(ticker.deltaMS));
	} catch (error) {
		if (app === created) app = null;
		if (created.renderer) created.destroy(true);
		if (disposed) return;
		viewLoadFailed.value = true;
		if (import.meta.env.DEV) diagnostics.value = [`Initialisation du renderer PixiJS impossible : ${String(error)}`];
	}
}

async function updateView(): Promise<void> {
	try {
		await repaint();
	} catch (error) {
		if (disposed) return;
		viewLoadFailed.value = true;
		if (import.meta.env.DEV) diagnostics.value = [`Erreur de rendu : ${String(error)}`];
	}
}

async function retryView(): Promise<void> {
	if (disposed || retrying.value) return;
	retrying.value = true;
	try {
		if (!app) await setup();
		if (app) await updateView();
	} finally {
		retrying.value = false;
	}
}

onMounted(() => {
	if (typeof ResizeObserver !== 'undefined' && mount.value) {
		resizeObserver = new ResizeObserver(resizeBackingBuffer);
		resizeObserver.observe(mount.value);
	}
	window.addEventListener('resize', resizeBackingBuffer);
	window.visualViewport?.addEventListener('resize', resizeBackingBuffer);
	watchPixelRatio();
	void retryView();
});

watch(
	() => [
		props.scene,
		props.guardians,
		props.stageKey,
		props.frameFor,
		props.assetBase,
		props.showUnverifiedSameNameOverlays,
		debugWalls.value,
		calibrationVersion.value
	],
	() => {
		void updateView();
	}
);

watch(
	() => [props.actors, props.facingRight],
	() => {
		// Do not mix a NEW actor coordinate system with an OLD rendered viewport
		// while a new server view is still waiting for its textures.
		if (app && renderedScene === props.scene) syncActors();
	}
);

onBeforeUnmount(() => {
	resizeObserver?.disconnect();
	ratioQuery?.removeEventListener('change', watchPixelRatio);
	window.removeEventListener('resize', resizeBackingBuffer);
	window.visualViewport?.removeEventListener('resize', resizeBackingBuffer);
	disposed = true;
	++generation;
	for (const state of actorNodes.values()) {
		if (state.visual instanceof AnimatedSprite) state.visual.stop();
	}
	clearGuardianNodes();
	actorNodes.clear();
	renderedViewport = null;
	renderedScene = null;
	mtTerrainTexture?.destroy(true);
	mtTerrainTexture = null;
	app?.destroy(true, { children: true });

	app = null;
	originalMask = null;
});
</script>

<style scoped>
.mt-dungeon-renderer {
	width: 100%;
	height: 100%;
	position: relative;
}
.mt-dungeon-renderer__stage {
	width: 100%;
	aspect-ratio: 1;
	overflow: hidden;
}
.mt-dungeon-renderer__stage :deep(canvas) {
	display: block;
	width: 100%;
	height: auto;
	image-rendering: pixelated;
}
.mt-dungeon-renderer__notice {
	padding: 0.5rem;
}
.mt-dungeon-renderer__notice button {
	min-block-size: 44px;
}
.mt-dungeon-renderer__notice p {
	margin: 0 0 0.25rem;
}
</style>
