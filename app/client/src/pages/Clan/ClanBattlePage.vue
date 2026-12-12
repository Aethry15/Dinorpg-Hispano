<!-- One battle of the Clan Championship: the board, the score and the viewer's Dinoz. -->
<template>
	<TitleHeader :title="$t('clanBattle.pageTitle')" :header="$t('clanBattle.title')" />
	<div v-if="battle" class="battle">
		<div class="bar scoreBar">
			<RouterLink class="clanName left" :to="{ name: 'ClanChampionship', params: { id: battle.left.clanId } }">
				{{ battle.left.name }}
			</RouterLink>
			<span class="score">{{ shownScore.left }} - {{ shownScore.right }}</span>
			<RouterLink class="clanName right" :to="{ name: 'ClanChampionship', params: { id: battle.right.clanId } }">
				{{ battle.right.name }}
			</RouterLink>
		</div>
		<div class="bar timeBar">
			<img :src="getImgURL('icons', 'small_hourglass')" alt="" class="clock" />
			<!-- In a replay: how far into the battle the step shown happened. -->
			<span v-if="replay">{{ replayClock }}</span>
			<span v-else-if="battle.status === 'active'">{{ exactTime(msLeft) }}</span>
			<span v-else-if="battle.status === 'scheduled'">
				{{ $t('clanBattle.startsIn', { time: exactTime(msToStart) }) }}
			</span>
			<span v-else>{{ $t('clanBattle.finished') }}</span>
		</div>

		<div class="arena" :style="{ '--board-height': `${boardWidth + 10}px` }">
			<!-- The viewer's Dinoz: a narrow column right of the board, or a row under it on a narrow screen. -->
			<aside v-if="battle.viewer.side && battle.status !== 'finished'" class="roster">
				<h2>{{ $t('clanBattle.yourDinoz') }}</h2>
				<p>{{ $t('clanBattle.slotsShort', { max: maxPerPlayer, left: battle.viewer.slotsLeft }) }}</p>
				<ul>
					<!-- On the board: its moves, and the way out from its own touchline. -->
					<li
						v-for="unit in ownUnits"
						:key="`u${unit.id}`"
						class="onBoard"
						:class="{ selected: selected?.id === unit.id }"
						@click="select(unit)"
					>
						<DinozMini :display="unit.display" :width="40" :height="40" />
						<strong>{{ unit.name }} <ClanEggRankBadge :rank="unit.clanEggRank" /></strong>
						<span>{{ $t('clanBattle.life', { life: unit.life, max: unit.maxLife }) }}</span>
						<b>{{ $t('clanBattle.moves', { moves: unit.moves ?? 0 }) }}</b>
						<span v-if="unit.nextMoveAt">
							{{ $t('clanBattle.nextShort', { time: duration(msUntil(unit.nextMoveAt)) }) }}
						</span>
						<!-- Only from its clan's first column; elsewhere the button stays greyed out. -->
						<button
							class="enter"
							type="button"
							:disabled="busy || battle.status !== 'active' || !canLeave(unit)"
							v-tippy="{ content: $t('clanBattle.leaveHelp'), theme: 'small' }"
							@click.stop="leave(unit)"
						>
							{{ $t('clanBattle.leaveShort') }}
						</button>
					</li>
					<li
						v-for="dinoz in roster"
						:key="dinoz.dinozId"
						:class="{ blocked: !!dinoz.blocked }"
						v-tippy="{
							content: dinoz.blocked ? $t(`clanBattle.blocked.${dinoz.blocked}`, { place: placeName, level: battle?.viewer.maxLevel }) : '',
							theme: 'small'
						}"
					>
						<DinozMini :display="dinoz.display" :width="40" :height="40" />
						<strong>{{ dinoz.name }} <ClanEggRankBadge :rank="dinoz.clanEggRank" /></strong>
						<span>{{ $t('clanBattle.life', { life: dinoz.life, max: dinoz.maxLife }) }}</span>
						<em v-if="dinoz.blocked">{{ $t(`clanBattle.blockedShort.${dinoz.blocked}`) }}</em>
						<button
							v-else
							class="enter"
							type="button"
							:disabled="busy || battle.viewer.slotsLeft === 0 || battle.status !== 'active'"
							@click="join(dinoz.dinozId)"
						>
							{{ $t('clanBattle.enter') }}
						</button>
					</li>
				</ul>
			</aside>
		<div class="boardFrame">
			<div
				ref="board"
				class="board"
				:class="`theme-${battle.theme}`"
				@pointermove="pointCell"
				@pointerdown="pointCell"
				@pointerleave="leaveBoard"
			>
				<div
					class="scoreLine left"
					:style="{ left: `${shownLines.left * cellPercent}%` }"
					v-tippy="{ content: lineTip('left'), theme: 'small' }"
				/>
				<div
					class="scoreLine right"
					:style="{ left: `${(battle.width - shownLines.right) * cellPercent}%` }"
					v-tippy="{ content: lineTip('right'), theme: 'small' }"
				/>
				<div
					v-for="obstacle in battle.obstacles"
					:key="`o${obstacle.x}-${obstacle.y}`"
					class="cell obstacle"
					:class="{ stump: obstacle.stump }"
					:style="cellStyle(obstacle)"
				/>
				<button
					v-for="unit in boardUnits"
					:key="unit.id"
					type="button"
					class="cell unit"
					:class="[unit.side, { own: isOwn(unit), selected: selected?.id === unit.id }]"
					:style="cellStyle(unit)"
					:aria-label="unitLabel(unit)"
					v-tippy="{ content: unitLabel(unit), theme: 'small' }"
					@click="select(unit)"
				>
					<DinozMini
						v-if="spriteSize"
						:key="`${unit.dinozId}-${spriteSize}`"
						class="sprite"
						:display="unit.display"
						:width="spriteSize"
						:height="spriteSize"
						:scale="spriteScale"
						:flip="unit.side === 'right'"
					/>
					<!-- The selected Dinoz: a bare life line (no numbers, so the board stays readable)... -->
					<span v-if="selected?.id === unit.id && !replay" class="lifeLine">
						<i :style="{ width: `${lifePercent(unit)}%` }" :class="lifeLevel(unit)" />
					</span>
					<!-- ...and, if it belongs to someone else, its master. -->
					<span
						v-if="selected?.id === unit.id && !isOwn(unit)"
						class="master"
						:class="masterPlacement(unit)"
					>
						{{ unit.name }} <ClanEggRankBadge :rank="unit.clanEggRank" /> ·
					<i18n-t keypath="clanBattle.owner" tag="span">
						<template #name>
							<b>{{ unit.userName }}</b>
						</template>
					</i18n-t>
					</span>
				</button>
				<button
					v-for="target in targets"
					:key="`t${target.x}-${target.y}`"
					type="button"
					class="cell target"
					:class="target.kind"
					:style="cellStyle(target)"
					:disabled="busy"
					:aria-label="$t(`clanBattle.${target.kind}`)"
					@click="moveTo(target)"
				/>
				<!-- In a replay, the cell fought over at the step shown. -->
				<span v-if="replayClash" class="cell clash" :style="cellStyle(replayClash)" />
				<span
					v-for="popup in shownPopups"
					:key="popup.key"
					class="cell loss"
					:class="{ dead: popup.dead, held: !!replay }"
					:style="cellStyle(popupCell(popup))"
				>
					-{{ popup.lost }}
				</span>
			</div>
		</div>

		<!-- The square under the pointer (or the last one touched on a phone), named like a chart: column letter, row number. -->
		<p class="cellName">{{ pointedCell || '\u00a0' }}</p>
		<p class="hint">{{ $t('clanBattle.placeOnly', { place: placeName }) }}</p>

		<!-- The Clan Championship egg this player won when the battle ended. -->
		<p v-if="battle.viewer.egg" class="eggWon">
			<img :src="getImgURL('item', `item_clan_egg_${battle.viewer.egg.toLowerCase()}`)" alt="" />
			<span
				v-html="
					formatContent(
						$t('clanBattle.eggWon', { name: $t(`items.name.clan_egg_${battle.viewer.egg.toLowerCase()}`) })
					)
				"
			/>
		</p>

		<!-- The whole battle again, step by step, once it is over. -->
		<div v-if="battle.status === 'finished'" class="replay" :class="{ open: !!replay }">
			<button v-if="!replay" class="ctl wide" type="button" :disabled="loadingReplay" @click="openReplay">
				&#9654; {{ $t('clanBattle.replay') }}
			</button>
			<template v-else>
				<p class="replayEvent" :class="currentEvent?.type">{{ replayText }}</p>
				<div class="replayControls">
					<button
						class="ctl"
						type="button"
						:aria-label="$t('clanBattle.replayStart')"
						:disabled="replayStep === 0"
						@click="seek(0)"
					>
						&#9664;&#9664;
					</button>
					<button
						class="ctl"
						type="button"
						:aria-label="$t('clanBattle.replayBack')"
						:disabled="replayStep === 0"
						@click="seek(replayStep - 1)"
					>
						&#9664;
					</button>
					<button
						class="ctl play"
						type="button"
						:aria-label="$t(playing ? 'clanBattle.replayPause' : 'clanBattle.replayPlay')"
						@click="togglePlay"
					>
						<span v-if="playing">&#10074;&#10074;</span>
						<span v-else>&#9654;</span>
					</button>
					<button
						class="ctl"
						type="button"
						:aria-label="$t('clanBattle.replayNext')"
						:disabled="replayStep >= replayTotal"
						@click="seek(replayStep + 1)"
					>
						&#9654;
					</button>
					<button
						class="ctl"
						type="button"
						:aria-label="$t('clanBattle.replayEnd')"
						:disabled="replayStep >= replayTotal"
						@click="seek(replayTotal)"
					>
						&#9654;&#9654;
					</button>
					<input
						class="seek"
						type="range"
						min="0"
						:max="replayTotal"
						:value="replayStep"
						:aria-label="$t('clanBattle.replayStep', { step: replayStep, total: replayTotal })"
						@input="seek(Number(($event.target as HTMLInputElement).value))"
					/>
					<button class="ctl" type="button" :aria-label="$t('clanBattle.replaySpeed')" @click="cycleSpeed">
						x{{ speed }}
					</button>
				</div>
				<p class="replayMeta">
					{{ $t('clanBattle.replayStep', { step: replayStep, total: replayTotal }) }}
					<template v-if="currentEvent?.type === 'fight'">
						·
						<button class="link" type="button" @click="watchReplayFight">{{ $t('clanBattle.watch') }}</button>
					</template>
					·
					<button class="link" type="button" @click="closeReplay">{{ $t('clanBattle.replayExit') }}</button>
				</p>
			</template>
		</div>
		</div>

		<section class="panel">
			<h2>{{ $t('clanBattle.fights') }}</h2>
			<label class="toggle">
				<input v-model="showFights" type="checkbox" />
				{{ $t('clanBattle.showFights') }}
			</label>
			<p v-if="battle.fights.length === 0" class="hint">{{ $t('clanBattle.noFights') }}</p>
			<ul v-else class="fights">
				<li v-for="fight in battle.fights" :key="fight.id">
					<span :class="fight.attackerSide">{{ fight.attacker }}</span>
					{{ $t('clanBattle.attacked') }}
					<span :class="fight.attackerSide === 'left' ? 'right' : 'left'">{{ fight.defender }}</span>
					<small>
						({{ $t('clanBattle.fighters', { count: fight.fighters }) }},
						{{ $t(fight.attackerWon ? 'clanBattle.attackerWon' : 'clanBattle.defenderHeld') }})
					</small>
					<button class="link" type="button" @click="watching = fight.archiveId">
						{{ $t('clanBattle.watch') }}
					</button>
				</li>
			</ul>
		</section>

		<ClanBattleFight v-if="watching" :key="watching" :archiveId="watching" @close="watching = null" />
	</div>
	<Loading v-else />
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import {
	CLAN_BATTLE_MAX_DINOZ_PER_PLAYER,
	type ClanBattleCandidate,
	type ClanBattleCell,
	type ClanBattleDinozView,
	type ClanBattleFightView,
	type ClanBattleLoss,
	type ClanBattleReplay,
	type ClanBattleReplayEvent,
	type ClanBattleReplayFrame,
	type ClanBattleSide,
	type ClanBattleView,
	canLeaveClanBattle,
	clanBattleReplayFrame,
	resolveClanBattleMove
} from '@dinorpg/core/models/clan/clanBattle.js';
import ClanBattleFight from '../../components/clan/ClanBattleFight.vue';
import ClanEggRankBadge from '../../components/dinoz/ClanEggRankBadge.vue';
import DinozMini from '../../components/dinoz/DinozMini.vue';
import Loading from '../../components/utils/Loading.vue';
import TitleHeader from '../../components/utils/TitleHeader.vue';
import { ClanBattleService } from '../../services/clanBattle.service.js';
import { placeList } from '../../constants/place.js';
import { userStore } from '../../store/userStore.js';
import { errorHandler } from '../../utils/errorHandler.js';

type Target = ClanBattleCell & { kind: 'move' | 'attack' };
/** Life points a Dinoz just lost in a fight, shown over it for a moment. */
type Popup = ClanBattleLoss & { key: string; until: number };
const POPUP_MS = 4000;
const SHOW_FIGHTS_KEY = 'clanBattle.showFights';
const REFRESH_MS = 12_000;
/** Time a replay step stays on screen at normal speed. */
const REPLAY_STEP_MS = 900;
const REPLAY_SPEEDS = [1, 2, 4, 8];

export default defineComponent({
	name: 'ClanBattlePage',
	components: { ClanBattleFight, ClanEggRankBadge, DinozMini, Loading, TitleHeader },
	data() {
		return {
			battle: null as ClanBattleView | null,
			selectedId: null as number | null,
			pointedCell: '',
			busy: false,
			watching: null as string | null,
			popups: [] as Popup[],
			// Fights already seen, so only new ones show their life losses; not set until the first load.
			lastFightId: null as number | null,
			unseenFights: [] as ClanBattleFightView[],
			showFights: localStorage.getItem(SHOW_FIGHTS_KEY) !== 'no',
			// Server clock minus this device's clock, so countdowns follow the server.
			clockOffset: 0,
			now: Date.now(),
			boardWidth: 0,
			timers: [] as number[],
			observer: null as ResizeObserver | null,
			maxPerPlayer: CLAN_BATTLE_MAX_DINOZ_PER_PLAYER,
			replay: null as ClanBattleReplay | null,
			// How many of the replay's events have happened on the board shown.
			replayStep: 0,
			loadingReplay: false,
			playing: false,
			speed: 1,
			playTimer: 0
		};
	},
	computed: {
		battleId(): number {
			return Number(this.$route.params.id);
		},
		cellPercent(): number {
			return this.battle ? 100 / this.battle.width : 5;
		},
		// The small sprite, about 21px wide at scale 1 inside a 55px frame, keeps its usual size on a
		// full-width board (30px cells) and shrinks with the board on a narrow screen.
		spriteScale(): number {
			return this.battle && this.boardWidth ? this.boardWidth / this.battle.width / 30 : 0;
		},
		spriteSize(): number {
			return Math.round(55 * this.spriteScale);
		},
		ownUnits(): ClanBattleDinozView[] {
			return this.battle?.dinoz.filter(unit => this.isOwn(unit)) ?? [];
		},
		// The Dinoz the viewer can still send in: one that fell in this battle is out for good.
		roster(): ClanBattleCandidate[] {
			return this.battle?.viewer.candidates.filter(dinoz => dinoz.blocked !== 'fallen') ?? [];
		},
		selected(): ClanBattleDinozView | null {
			return this.boardUnits.find(unit => unit.id === this.selectedId) ?? null;
		},
		replayTotal(): number {
			return this.replay?.events.length ?? 0;
		},
		replayFrame(): ClanBattleReplayFrame | null {
			return this.replay ? clanBattleReplayFrame(this.replay.events, this.replayStep) : null;
		},
		/** The event the board shown has just gone through. */
		currentEvent(): ClanBattleReplayEvent | null {
			return this.replay && this.replayStep > 0 ? (this.replay.events[this.replayStep - 1] ?? null) : null;
		},
		// The Dinoz on the board: as they stand now, or as they stood at the replay's step.
		boardUnits(): ClanBattleDinozView[] {
			const { replay, replayFrame, battle } = this;
			if (!replay || !replayFrame) return battle?.dinoz ?? [];
			return replayFrame.units.flatMap(unit => {
				const who = replay.units.find(candidate => candidate.id === unit.id);
				if (!who) return [];
				return [
					{
						...unit,
						dinozId: who.dinozId,
						name: who.name,
						display: who.display,
						level: 0,
						life: who.maxLife,
						maxLife: who.maxLife,
						userId: '',
						userName: who.userName
					}
				];
			});
		},
		shownScore(): Record<ClanBattleSide, number> {
			if (this.replayFrame) return this.replayFrame.score;
			return { left: this.battle?.left.score ?? 0, right: this.battle?.right.score ?? 0 };
		},
		shownLines(): Record<ClanBattleSide, number> {
			if (this.replayFrame) return this.replayFrame.lines;
			return { left: this.battle?.left.line ?? 0, right: this.battle?.right.line ?? 0 };
		},
		shownPopups(): Popup[] {
			const event = this.currentEvent;
			if (!this.replay) return this.popups;
			if (event?.type !== 'fight') return [];
			return event.losses
				.filter(loss => loss.lost > 0)
				.map(loss => ({ ...loss, key: `r${event.id}-${loss.id}`, until: 0 }));
		},
		replayClash(): ClanBattleCell | null {
			const event = this.currentEvent;
			if (event?.type !== 'fight') return null;
			const target = event.losses.find(loss => loss.id === event.target);
			if (target) return { x: target.x, y: target.y };
			// Older fights kept no losses: the defender's cell on the board just before.
			const before = clanBattleReplayFrame(this.replay?.events ?? [], this.replayStep - 1);
			const defender = before.units.find(unit => unit.id === event.target);
			if (defender) return { x: defender.x, y: defender.y };
			return event.x !== undefined && event.y !== undefined ? { x: event.x, y: event.y } : null;
		},
		replayClock(): string {
			const event = this.currentEvent;
			if (!this.replay || !event) return this.$t('clanBattle.replayStart');
			const elapsed = new Date(event.at).getTime() - new Date(this.replay.startAt).getTime();
			return this.$t('clanBattle.replayTime', { time: this.exactTime(Math.max(0, elapsed)) });
		},
		replayText(): string {
			const { replay, currentEvent: event } = this;
			if (!replay) return '';
			if (!event) return this.$t(replay.events.length > 0 ? 'clanBattle.replayStart' : 'clanBattle.replayEmpty');
			const name = (id: number) => replay.units.find(unit => unit.id === id)?.name ?? '?';
			switch (event.type) {
				case 'join':
					return this.$t('clanBattle.replayJoin', { name: name(event.unit), cell: this.cellName(event) });
				case 'move':
					return this.$t('clanBattle.replayMove', { name: name(event.unit), cell: this.cellName(event) });
				case 'leave':
					return this.$t('clanBattle.replayLeave', { name: name(event.unit) });
				case 'dead':
					return this.$t('clanBattle.replayDead', { names: event.units.map(name).join(', ') });
				case 'fight':
					return this.$t('clanBattle.replayFight', {
						name: name(event.unit),
						target: name(event.target),
						cell: this.replayClash ? this.cellName(this.replayClash) : '',
						result: this.$t(event.attackerWon ? 'clanBattle.attackerWon' : 'clanBattle.defenderHeld')
					});
				case 'count':
					return this.$t('clanBattle.replayCount', {
						left: event.left * event.counts,
						right: event.right * event.counts
					});
			}
			return '';
		},
		targets(): Target[] {
			const { battle, selected } = this;
			if (!battle || !selected || battle.status !== 'active' || !this.isOwn(selected) || !selected.moves) return [];
			const targets: Target[] = [];
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const cell = { x: selected.x + dx, y: selected.y + dy };
				const move = resolveClanBattleMove(battle.obstacles, battle.dinoz, selected, cell);
				if (move.type !== 'blocked') targets.push({ ...cell, kind: move.type === 'fight' ? 'attack' : 'move' });
			}
			return targets;
		},
		placeName(): string {
			if (!this.battle) return '';
			// The same names as the Dinoz list: the core's place keys do not all have a translation (e.g. the market).
			const placeId = this.battle.placeId;
			return this.$t(`place.name.${placeList.find(place => place.placeId === placeId)?.name ?? ''}`);
		},
		serverNow(): number {
			return this.now + this.clockOffset;
		},
		msLeft(): number {
			return this.msUntil(this.battle?.endAt);
		},
		msToStart(): number {
			return this.msUntil(this.battle?.startAt);
		},
		msToCount(): number {
			return this.msUntil(this.battle?.nextCountAt);
		}
	},
	watch: {
		showFights(value: boolean) {
			localStorage.setItem(SHOW_FIGHTS_KEY, value ? 'yes' : 'no');
		},
		// The losses of a fight being watched appear once its video is closed.
		watching(value: string | null) {
			if (!value) this.showLosses(this.unseenFights.splice(0));
		},
		battleId() {
			this.closeReplay();
			this.battle = null;
			this.selectedId = null;
			this.lastFightId = null;
			this.popups = [];
			void this.refresh();
		}
	},
	async mounted() {
		await this.refresh();
		this.timers.push(
			window.setInterval(() => {
				this.now = Date.now();
				if (this.popups.length > 0) this.popups = this.popups.filter(popup => popup.until > this.now);
			}, 1000)
		);
		this.timers.push(
			window.setInterval(() => {
				if (!document.hidden && !this.busy && !this.watching && !this.replay) void this.refresh(true);
			}, REFRESH_MS)
		);
	},
	beforeUnmount() {
		this.timers.forEach(timer => window.clearInterval(timer));
		this.pause();
		this.observer?.disconnect();
	},
	methods: {
		apply(battle: ClanBattleView) {
			this.battle = battle;
			this.clockOffset = new Date(battle.serverTime).getTime() - Date.now();
			this.now = Date.now();
			const seen = this.lastFightId;
			this.lastFightId = Math.max(seen ?? 0, ...battle.fights.map(fight => fight.id));
			if (seen !== null) {
				const fresh = battle.fights.filter(fight => fight.id > seen);
				if (this.watching) this.unseenFights.push(...fresh);
				else this.showLosses(fresh);
			}
			if (!this.selected) this.selectedId = battle.dinoz.find(unit => this.isOwn(unit))?.id ?? null;
			void this.$nextTick(this.watchBoard);
		},
		showLosses(fights: ClanBattleFightView[]) {
			const until = Date.now() + POPUP_MS;
			for (const fight of fights) {
				for (const loss of fight.losses) {
					if (loss.lost > 0) this.popups.push({ ...loss, key: `${fight.id}-${loss.id}`, until });
				}
			}
		},
		// Over the Dinoz where it stands now, or over the cell where it fell.
		popupCell(popup: Popup): ClanBattleCell {
			return this.boardUnits.find(unit => unit.id === popup.id) ?? popup;
		},
		watchBoard() {
			const board = this.$refs.board as HTMLElement | undefined;
			if (!board || this.observer) return;
			this.observer = new ResizeObserver(([entry]) => (this.boardWidth = entry.contentRect.width));
			this.observer.observe(board);
			this.boardWidth = board.clientWidth;
		},
		async refresh(quiet = false) {
			try {
				this.apply(await ClanBattleService.getBattle(this.battleId));
			} catch (e) {
				if (!quiet) errorHandler.handle(e, this.$toast);
			}
		},
		async act(action: () => Promise<void>) {
			if (this.busy) return;
			this.busy = true;
			try {
				await action();
			} catch (e) {
				errorHandler.handle(e, this.$toast);
				await this.refresh(true);
			} finally {
				this.busy = false;
			}
		},
		join(dinozId: number) {
			return this.act(async () => {
				const battle = await ClanBattleService.join(this.battleId, dinozId);
				this.apply(battle);
				this.selectedId = battle.dinoz.find(unit => unit.dinozId === dinozId)?.id ?? this.selectedId;
			});
		},
		leave(unit: ClanBattleDinozView) {
			return this.act(async () => {
				this.apply(await ClanBattleService.leave(this.battleId, unit.dinozId));
			});
		},
		moveTo(target: Target) {
			const unit = this.selected;
			if (!unit) return;
			return this.act(async () => {
				const result = await ClanBattleService.move(this.battleId, unit.dinozId, target.x, target.y);
				if (result.fightArchiveId && this.showFights) this.watching = result.fightArchiveId;
				this.apply(result.battle);
			});
		},
		select(unit: ClanBattleDinozView) {
			this.selectedId = unit.id;
		},
		isOwn(unit: ClanBattleDinozView): boolean {
			return unit.userId === userStore().id;
		},
		canLeave(unit: ClanBattleDinozView): boolean {
			return canLeaveClanBattle(unit);
		},
		cellStyle(cell: ClanBattleCell) {
			return {
				left: `${cell.x * this.cellPercent}%`,
				top: `${cell.y * (100 / (this.battle?.height ?? 20))}%`
			};
		},
		lifePercent(unit: ClanBattleDinozView): number {
			return unit.maxLife > 0 ? Math.max(0, Math.min(100, (unit.life / unit.maxLife) * 100)) : 0;
		},
		lifeLevel(unit: ClanBattleDinozView): string {
			const percent = this.lifePercent(unit);
			return percent > 50 ? 'high' : percent > 25 ? 'mid' : 'low';
		},
		// The master's label opens away from the board's edges so it is never cut off.
		masterPlacement(unit: ClanBattleDinozView): string[] {
			const width = this.battle?.width ?? 20;
			return [
				unit.y < 2 ? 'below' : 'above',
				unit.x < 3 ? 'fromLeft' : unit.x > width - 4 ? 'fromRight' : 'centred'
			];
		},
		pointCell(event: PointerEvent) {
			const board = this.$refs.board as HTMLElement | undefined;
			if (!board || !this.battle) return;
			const box = board.getBoundingClientRect();
			const x = Math.floor(((event.clientX - box.left) / box.width) * this.battle.width);
			const y = Math.floor(((event.clientY - box.top) / box.height) * this.battle.height);
			if (x < 0 || y < 0 || x >= this.battle.width || y >= this.battle.height) return;
			this.pointedCell = this.cellName({ x, y });
		},
		/** A square named like a chart: column letter, row number. */
		cellName(cell: ClanBattleCell): string {
			return `${String.fromCharCode(65 + cell.x)}${cell.y}`;
		},
		// A mouse leaving the board clears the name; a finger lifting off keeps the last square touched.
		leaveBoard(event: PointerEvent) {
			if (event.pointerType === 'mouse') this.pointedCell = '';
		},
		unitLabel(unit: ClanBattleDinozView): string {
			const owner = `${unit.name} · ${this.$t('clanBattle.owner', { name: unit.userName })}`;
			// A replay does not know how much life each Dinoz had at each step.
			if (this.replay) return owner;
			return `${owner} · ${this.$t('clanBattle.life', { life: unit.life, max: unit.maxLife })}`;
		},
		lineTip(side: ClanBattleSide): string {
			const clan = this.battle?.[side];
			return this.$t('clanBattle.lineTip', { clan: clan?.name ?? '', points: this.shownLines[side] });
		},
		msUntil(date: string | null | undefined): number {
			return date ? Math.max(0, new Date(date).getTime() - this.serverNow) : 0;
		},
		async openReplay() {
			if (this.loadingReplay) return;
			this.loadingReplay = true;
			try {
				this.replay = await ClanBattleService.getReplay(this.battleId);
				this.selectedId = null;
				this.replayStep = 0;
				this.play();
			} catch (e) {
				errorHandler.handle(e, this.$toast);
			} finally {
				this.loadingReplay = false;
			}
		},
		closeReplay() {
			this.pause();
			this.replay = null;
			this.replayStep = 0;
			this.selectedId = null;
		},
		seek(step: number) {
			this.pause();
			this.replayStep = Math.max(0, Math.min(this.replayTotal, step));
		},
		play() {
			this.pause();
			if (this.replayStep >= this.replayTotal) this.replayStep = 0;
			this.playing = true;
			this.playTimer = window.setInterval(() => {
				if (this.replayStep >= this.replayTotal) this.pause();
				else this.replayStep++;
			}, REPLAY_STEP_MS / this.speed);
		},
		pause() {
			window.clearInterval(this.playTimer);
			this.playing = false;
		},
		togglePlay() {
			if (this.playing) this.pause();
			else this.play();
		},
		cycleSpeed() {
			this.speed = REPLAY_SPEEDS[(REPLAY_SPEEDS.indexOf(this.speed) + 1) % REPLAY_SPEEDS.length];
			if (this.playing) this.play();
		},
		watchReplayFight() {
			const event = this.currentEvent;
			if (event?.type !== 'fight') return;
			this.pause();
			this.watching = event.archiveId;
		},
		// The battle's own clock, to the second: 47h 05m 09s.
		exactTime(ms: number): string {
			const seconds = Math.floor(ms / 1000);
			const pad = (value: number) => String(value).padStart(2, '0');
			return `${Math.floor(seconds / 3600)}h ${pad(Math.floor((seconds % 3600) / 60))}m ${pad(seconds % 60)}s`;
		},
		duration(ms: number): string {
			const seconds = Math.floor(ms / 1000);
			const days = Math.floor(seconds / 86_400);
			const hours = Math.floor((seconds % 86_400) / 3600);
			const minutes = Math.floor((seconds % 3600) / 60);
			if (days > 0) return this.$t('clanBattle.time.days', { days, hours });
			if (hours > 0) return this.$t('clanBattle.time.hours', { hours, minutes });
			return this.$t('clanBattle.time.minutes', { minutes, seconds: seconds % 60 });
		}
	}
});
</script>

<style lang="scss" scoped>
$left: #49cdf0;
$right: #f08a24;

.battle {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 8px;
	width: 100%;
	padding: 0 8px 12px;
	box-sizing: border-box;
}
.bar {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: 8px;
	min-width: min(360px, 100%);
	padding: 3px 18px;
	border-radius: 12px;
	background: #bc693c;
	border: 1px solid #8a4320;
	box-shadow: inset 0 0 0 1px #d98a56;
	color: #ffe9a8;
	font-family: 'Berlin Sans FB Demi', 'Trebuchet MS', 'Segoe UI', Arial, sans-serif;
	font-size: 15px;
	font-weight: bold;
	font-variant: small-caps;
	letter-spacing: 0.3px;
	text-shadow: 0 1px 0 #6b2e12;
	box-sizing: border-box;
}
.scoreBar {
	.clanName {
		flex: 1 1 0;
		color: inherit;
		text-decoration: none;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		&.left {
			text-align: right;
		}
		&:hover {
			text-decoration: underline;
		}
	}
	.score {
		color: #fff;
		font-size: 1.15em;
		white-space: nowrap;
	}
}
.clock {
	width: 14px;
	height: 14px;
}
.arena {
	position: relative;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 8px;
	width: min(100%, 620px);
}
// The viewer's Dinoz, one small card each.
.roster {
	order: 1;
	width: 100%;
	padding: 5px;
	border: 1px solid #c97d49;
	border-radius: 6px;
	background: #fce3bb;
	box-sizing: border-box;
	font-size: 11px;
	line-height: 1.2;
	text-align: center;
	h2 {
		margin: 0;
		font-family: 'Berlin Sans FB Demi', 'Trebuchet MS', 'Segoe UI', Arial, sans-serif;
		font-size: 13px;
		font-variant: small-caps;
		color: #a5512d;
	}
	p {
		margin: 0 0 4px;
		font-style: italic;
	}
	ul {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 84px;
		padding: 3px 2px 4px;
		border: 1px solid #e8c391;
		border-radius: 4px;
		background: #fff1d6;
		box-sizing: border-box;
		&.blocked {
			opacity: 0.65;
		}
		&.onBoard {
			cursor: pointer;
		}
		&.selected {
			border-color: #c97d49;
			box-shadow: 0 0 0 1px #c97d49;
		}
	}
	strong {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: #7b3a1c;
	}
	em {
		color: #a3160f;
	}
	.enter {
		margin-top: 2px;
		padding: 1px 8px 2px;
		border: 1px solid #7b2a12;
		border-radius: 3px;
		background: linear-gradient(#e2623a, #b83a1c);
		box-shadow: inset 0 0 0 1px #f0a35c;
		color: #ffe9a8;
		font: inherit;
		font-weight: bold;
		font-variant: small-caps;
		cursor: pointer;
		&:hover:not(:disabled) {
			filter: brightness(1.12);
		}
		&:disabled {
			filter: grayscale(0.8);
			cursor: default;
		}
	}
}
// Beside the board wherever the page leaves room at its right: the board stays centred.
@media (min-width: 840px) and (max-width: 874.98px), (min-width: 940px) {
	.roster {
		position: absolute;
		top: 0;
		left: calc(100% + 6px);
		width: 96px;
		max-height: var(--board-height);
		overflow-y: auto;
		scrollbar-width: thin;
		ul {
			flex-direction: column;
			flex-wrap: nowrap;
			align-items: center;
		}
	}
}
.boardFrame {
	width: 100%;
	padding: 5px;
	border-radius: 4px;
	background: linear-gradient(135deg, #d9b24a, #a8802a 50%, #d9b24a);
	box-shadow: 0 1px 4px rgb(60 30 10 / 50%);
	box-sizing: border-box;
}
.board {
	position: relative;
	width: 100%;
	aspect-ratio: 1;
	overflow: hidden;
	// Grass, then the grid: one line every twentieth of the board.
	background:
		repeating-linear-gradient(to right, rgb(190 220 120 / 30%) 0 1px, transparent 1px 5%),
		repeating-linear-gradient(to bottom, rgb(190 220 120 / 30%) 0 1px, transparent 1px 5%),
		radial-gradient(ellipse at 50% 40%, #56801f, #3f6718 65%, #2c4c12);
	box-shadow:
		inset 0 0 0 2px rgb(210 235 150 / 40%),
		inset 0 0 40px rgb(8 24 4 / 55%);
	// The championship final: a scorched, darker field lit by the embers of war.
	&.theme-final {
		background:
			repeating-linear-gradient(to right, rgb(220 170 120 / 18%) 0 1px, transparent 1px 5%),
			repeating-linear-gradient(to bottom, rgb(220 170 120 / 18%) 0 1px, transparent 1px 5%),
			radial-gradient(ellipse at 50% 45%, rgb(120 30 15 / 35%), transparent 60%),
			radial-gradient(ellipse at 50% 40%, #3a3a1c, #2a2914 60%, #15140a);
		box-shadow:
			inset 0 0 0 2px rgb(200 120 80 / 35%),
			inset 0 0 60px rgb(5 3 1 / 80%);
	}
}
.cell {
	position: absolute;
	width: 5%;
	height: 5%;
	padding: 0;
	border: 0;
	background: none;
	box-sizing: border-box;
}
.obstacle {
	background: url('../../assets/clanBattle/mushroom.svg') center 70% / 128% no-repeat;
	.theme-cactus & {
		background-image: url('../../assets/clanBattle/cactus.svg');
	}
	&.stump {
		background-image: url('../../assets/clanBattle/stump.svg');
	}
	// The final's board: red war flags, and here and there the bones of a fallen Dinoz.
	.theme-final & {
		background-image: url('../../assets/clanBattle/flag.svg');
		&.stump {
			background-image: url('../../assets/clanBattle/skeleton.svg');
		}
	}
}
.unit {
	display: flex;
	align-items: flex-end;
	justify-content: center;
	cursor: pointer;
	overflow: visible;
	z-index: 2;
	// A Dinoz glides from its cell to the next one, as on the original board.
	transition:
		left 0.45s ease-in-out,
		top 0.45s ease-in-out;
	&.left {
		background: rgb($left, 0.38);
		box-shadow: inset 0 0 0 1px rgb($left, 0.75);
	}
	&.right {
		background: rgb($right, 0.38);
		box-shadow: inset 0 0 0 1px rgb($right, 0.8);
	}
	&.own {
		box-shadow: inset 0 0 0 1px #fff6c4;
	}
	&.selected {
		box-shadow:
			inset 0 0 0 2px #fff,
			0 0 5px 1px #fff6c4;
		z-index: 3;
	}
	// The frame is wider than the cell and the Dinoz stands a little left of its centre, its feet at 58% of
	// its height: this puts the feet near the bottom of the cell.
	.sprite {
		flex: none;
		transform: translate(5%, 34%);
		pointer-events: none;
	}
	.lifeLine {
		position: absolute;
		left: 8%;
		right: 8%;
		bottom: 1px;
		height: 3px;
		background: rgb(0 0 0 / 65%);
		border-radius: 2px;
		pointer-events: none;
		i {
			display: block;
			height: 100%;
			border-radius: 2px;
			transition: width 0.4s ease;
			&.high {
				background: #6fdc3c;
			}
			&.mid {
				background: #f2c230;
			}
			&.low {
				background: #e8432c;
			}
		}
	}
	.master {
		position: absolute;
		z-index: 6;
		white-space: nowrap;
		padding: 2px 6px;
		border: 1px solid #c97d49;
		border-radius: 4px;
		background: rgb(48 24 10 / 92%);
		color: #ffe9b3;
		font-size: 11px;
		line-height: 1.2;
		pointer-events: none;
		&.above {
			bottom: calc(100% + 4px);
		}
		&.below {
			top: calc(100% + 4px);
		}
		&.centred {
			left: 50%;
			transform: translateX(-50%);
		}
		&.fromLeft {
			left: 0;
		}
		&.fromRight {
			right: 0;
		}
	}
}
.target {
	z-index: 4;
	cursor: pointer;
	border-radius: 3px;
	&.move {
		background: rgb(255 255 255 / 35%);
		box-shadow: inset 0 0 0 2px rgb(255 255 255 / 85%);
	}
	&.attack {
		background: rgb(230 40 30 / 35%);
		box-shadow: inset 0 0 0 2px #ffd34d;
	}
	&:hover:not(:disabled) {
		filter: brightness(1.3);
	}
	&:disabled {
		cursor: wait;
	}
}
// Life points lost in a fight: a red number that rises over the Dinoz and fades.
.loss {
	z-index: 5;
	display: flex;
	align-items: flex-start;
	justify-content: center;
	color: #ff4a3a;
	font-size: 13px;
	font-weight: bold;
	line-height: 1;
	white-space: nowrap;
	text-shadow:
		0 0 2px #000,
		1px 1px 0 #2b0502,
		-1px -1px 0 #2b0502,
		1px -1px 0 #2b0502,
		-1px 1px 0 #2b0502;
	pointer-events: none;
	animation: loss 4s ease-out forwards;
	&.dead {
		color: #fff;
		font-size: 14px;
	}
	// In a replay the losses stay on screen as long as their step does.
	&.held {
		animation: none;
	}
}
// The cell fought over at the replay's step.
.clash {
	z-index: 4;
	border-radius: 3px;
	box-shadow:
		inset 0 0 0 2px #ff4a3a,
		0 0 8px 2px rgb(255 74 58 / 70%);
	pointer-events: none;
	animation: clash 0.7s ease-in-out infinite alternate;
}
@keyframes clash {
	from {
		opacity: 0.55;
	}
	to {
		opacity: 1;
	}
}
@keyframes loss {
	0% {
		opacity: 0;
		transform: translateY(30%);
	}
	10% {
		opacity: 1;
		transform: translateY(-45%);
	}
	80% {
		opacity: 1;
		transform: translateY(-85%);
	}
	100% {
		opacity: 0;
		transform: translateY(-110%);
	}
}
.scoreLine {
	position: absolute;
	top: 0;
	bottom: 0;
	width: 2px;
	z-index: 1;
	transition: left 0.45s ease-in-out;
	// Each line is drawn on its own clan's side of the column edge, so both show when they meet.
	&.left {
		margin-left: -2px;
		background: $left;
		box-shadow: 0 0 3px $left;
	}
	&.right {
		background: $right;
		box-shadow: 0 0 3px $right;
	}
}
@media (prefers-reduced-motion: reduce) {
	.unit,
	.scoreLine {
		transition: none;
	}
}
.cellName {
	margin: 4px 0 0;
	text-align: center;
	font-weight: bold;
	color: #7a3f1d;
	min-height: 1.2em;
}
.hint {
	margin: 0;
	font-size: 0.85em;
	font-style: italic;
	text-align: center;
}
// The egg won at the end of a championship battle.
.eggWon {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: 8px;
	margin: 6px auto 0;
	padding: 4px 10px;
	border: 1px solid #c58b4a;
	border-radius: 6px;
	background: #fff3d6;
	color: #5a2d10;
	img {
		width: 32px;
		height: 32px;
		image-rendering: pixelated;
	}
}
// The replay: a small button under the board, then the player once it is open.
.replay {
	align-self: flex-start;
	&.open {
		align-self: stretch;
		padding: 6px 8px;
		border: 1px solid #c97d49;
		border-radius: 6px;
		background: #fce3bb;
	}
	p {
		margin: 0;
		text-align: center;
	}
}
.replayEvent {
	min-height: 1.3em;
	font-weight: bold;
	color: #7b3a1c;
	&.fight {
		color: #a3160f;
	}
	&.count {
		color: #0f7f7a;
	}
}
.replayControls {
	display: flex;
	align-items: center;
	gap: 4px;
	margin: 5px 0 3px;
	.seek {
		flex: 1 1 auto;
		min-width: 60px;
		margin: 0 4px;
		accent-color: #bc693c;
		cursor: pointer;
	}
}
.replayMeta {
	font-size: 0.85em;
	font-style: italic;
	.link {
		margin-left: 0;
		font-style: normal;
	}
}
.ctl {
	flex: none;
	min-width: 28px;
	padding: 2px 6px 3px;
	border: 1px solid #7b2a12;
	border-radius: 4px;
	background: linear-gradient(#e2623a, #b83a1c);
	box-shadow: inset 0 0 0 1px #f0a35c;
	color: #ffe9a8;
	font: inherit;
	font-size: 12px;
	font-weight: bold;
	font-variant: small-caps;
	line-height: 1.2;
	letter-spacing: -1px;
	cursor: pointer;
	&.wide {
		padding: 3px 12px 4px;
		letter-spacing: 0.3px;
	}
	&.play {
		min-width: 34px;
	}
	&:hover:not(:disabled) {
		filter: brightness(1.12);
	}
	&:disabled {
		filter: grayscale(0.8);
		cursor: default;
	}
}
.panel {
	width: min(100%, 620px);
	padding: 8px 10px;
	border: 1px solid #c97d49;
	border-radius: 6px;
	background: #fce3bb;
	box-sizing: border-box;
	h2 {
		margin: 0 0 4px;
		font-size: 1em;
		font-variant: small-caps;
		color: #7b3a1c;
	}
	p {
		margin: 2px 0;
	}
}
.left {
	color: #0f7f7a;
}
.right {
	color: #b3560a;
}
.bar .left,
.bar .right {
	color: inherit;
}
.candidates,
.fights {
	margin: 6px 0 0;
	padding: 0;
	list-style: none;
}
.candidates li {
	display: flex;
	align-items: center;
	gap: 8px;
	padding: 4px 0;
	border-top: 1px solid #e8c391;
	.who {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
		font-size: 0.9em;
	}
	em {
		color: #a3160f;
	}
}
.fights li {
	padding: 3px 0;
	border-top: 1px solid #e8c391;
	font-size: 0.9em;
	span {
		font-weight: bold;
	}
}
.toggle {
	display: flex;
	align-items: center;
	gap: 6px;
	font-size: 0.9em;
}
.link {
	margin-left: 6px;
	padding: 0;
	border: 0;
	background: none;
	color: #7b3a1c;
	font: inherit;
	font-weight: bold;
	text-decoration: underline;
	cursor: pointer;
}
</style>
