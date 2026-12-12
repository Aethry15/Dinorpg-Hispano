<!-- One pairing of the Clan Championship. Its white score boxes open the board of the battle. -->
<template>
	<component
		:is="match.battleId ? 'RouterLink' : 'div'"
		class="tie"
		:class="{ stacked, mine: isMine, live: match.status === 'active' }"
		v-bind="match.battleId ? { to: { name: 'ClanBattle', params: { id: match.battleId } } } : {}"
	>
		<template v-for="side in sides" :key="side.key">
			<span class="clan" :class="[side.key, { winner: side.winner, out: side.out }]">
				{{ side.name }}
			</span>
			<span v-if="match.battleId" class="scoreBox" :class="side.key">{{ side.score }}</span>
		</template>
		<span v-if="!match.battleId" class="pass">
			{{
				stacked
					? $t('clanBattle.championship.pass')
					: $t('clanBattle.championship.bye', { points: byePoints })
			}}
		</span>
	</component>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue';
import {
	CLAN_CHAMPIONSHIP_BYE_POINTS,
	type ClanChampionshipMatchView
} from '@dinorpg/core/models/clan/clanChampionship.js';

export default defineComponent({
	name: 'ChampionshipMatch',
	props: {
		match: { type: Object as PropType<ClanChampionshipMatchView>, required: true },
		/** The clan whose page this is, to mark its pairings. */
		clanId: { type: Number, default: 0 },
		/** One clan above the other, as in a bracket, instead of side by side. */
		stacked: { type: Boolean, default: false }
	},
	data() {
		return { byePoints: CLAN_CHAMPIONSHIP_BYE_POINTS };
	},
	computed: {
		isMine(): boolean {
			return [this.match.left?.clanId, this.match.right?.clanId].includes(this.clanId);
		},
		sides() {
			const { match } = this;
			const decided = match.winnerClanId !== null && match.status !== 'active' && match.status !== 'scheduled';
			return (['left', 'right'] as const)
				.map(key => {
					const clan = match[key];
					return {
						key,
						clan,
						name: clan?.name ?? '',
						score: match[`${key}Score`] ?? 0,
						winner: decided && !!clan && clan.clanId === match.winnerClanId,
						out: decided && !!clan && clan.clanId !== match.winnerClanId
					};
				})
				.filter(side => side.clan || match.battleId);
		}
	}
});
</script>

<style lang="scss" scoped>
.tie {
	display: grid;
	grid-template-columns: 1fr auto auto 1fr;
	grid-template-areas: 'left leftScore rightScore right';
	align-items: center;
	gap: 6px;
	padding: 3px 4px;
	border-radius: 4px;
	color: #7b3a1c;
	font-variant: small-caps;
	font-weight: bold;
	text-decoration: none;
	&.mine {
		background: #fbe7c4;
	}
	&.stacked {
		grid-template-columns: 1fr auto;
		grid-template-areas: 'left leftScore' 'right rightScore';
		gap: 2px 6px;
		border: 1px solid #c97d49;
		background: #fce3bb;
		font-size: 0.9em;
	}
}
.clan {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	&.left {
		grid-area: left;
		text-align: right;
	}
	&.right {
		grid-area: right;
	}
	.stacked & {
		text-align: left;
	}
	&.winner {
		color: #2f7d1a;
	}
	&.out {
		opacity: 0.6;
	}
}
.scoreBox {
	min-width: 34px;
	padding: 1px 6px;
	border-radius: 3px;
	background: #fff8e6;
	color: #4a2a12;
	text-align: center;
	font-variant: normal;
	&.left {
		grid-area: leftScore;
	}
	&.right {
		grid-area: rightScore;
	}
	.live & {
		box-shadow: 0 0 0 1px #71b703;
	}
}
.tie:hover .scoreBox {
	background: #fff;
	box-shadow: 0 0 0 1px #c97d49;
}
.pass {
	grid-column: 2 / -1;
	font-size: 0.85em;
	font-style: italic;
	font-variant: normal;
	font-weight: normal;
}
</style>
