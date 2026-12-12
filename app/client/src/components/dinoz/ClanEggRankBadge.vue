<template>
	<span
		v-if="rank"
		class="clanEggRank"
		:class="`rank-${rank.toLowerCase()}`"
		v-tippy="{ content: tooltip, theme: 'normal' }"
		:aria-label="$t('clanBattle.eggRankTitle', { rank })"
		>{{ rank }}</span
	>
</template>

<script lang="ts">
import { CLAN_EGG_LIFE_BONUS, CLAN_EGG_RANK_PERKS, type ClanEggRank } from '@dinorpg/core/models/clan/clanEgg.js';
import { defineComponent, type PropType } from 'vue';


/** Rank of the Clan Championship egg a Dinoz hatched from, shown next to its name. */
export default defineComponent({
	name: 'ClanEggRankBadge',
	props: { rank: { type: String as PropType<ClanEggRank | undefined>, required: false } },
	computed: {
		tooltip(): string {
			if (!this.rank) return '';
			const perks = CLAN_EGG_RANK_PERKS[this.rank]
				.map(perk => `<li>${this.formatContent(this.$t(`clanBattle.eggPerk${perk}`))}</li>`)
				.join('');
			return (
				`<h1>${this.formatContent(this.$t('clanBattle.eggRankTitle', { rank: this.rank }))}</h1>` +
				`<p>${this.formatContent(this.$t('clanBattle.eggLife', { life: CLAN_EGG_LIFE_BONUS[this.rank] }))}</p>` +
				`<ul class="clanEggPerks">${perks}</ul>` +
				`<p><em>${this.formatContent(this.$t('clanBattle.eggRankOnly'))}</em></p>`
			);
		}
	}
});
</script>

<style lang="scss" scoped>
// Colours of each rank, the same as its egg: light, main, dark.
$ranks: (
	f: (#ffffff, #8b96a0, #15191d),
	e: (#fff0d8, #b8682c, #241004),
	d: (#f0ffd8, #2f9a34, #04200c),
	c: (#e8f6ff, #2670d8, #040f30),
	b: (#fbeaff, #8440d0, #16042e),
	a: (#fff0ea, #d82a38, #2a0208),
	s: (#fffce0, #eaa41c, #301800),
	ss: (#ffffff, #1e7ea8, #062a3c),
	sss: (#ffffff, #b060f0, #0c0424)
);

.clanEggRank {
	display: inline-block;
	flex-shrink: 0;
	vertical-align: middle;
	min-width: 1.6em;
	padding: 1px 3px;
	border-radius: 3px;
	font-family: inherit;
	font-size: 8pt;
	font-weight: bold;
	font-style: normal;
	line-height: 1.15;
	letter-spacing: 0;
	text-align: center;
	text-transform: none;
	cursor: help;
	@each $rank, $c in $ranks {
		&.rank-#{$rank} {
			color: nth($c, 1);
			background: linear-gradient(180deg, nth($c, 2), nth($c, 3));
			border: 1px solid nth($c, 2);
			box-shadow:
				0 0 0 1px nth($c, 3),
				inset 0 1px 0 rgba(255, 255, 255, 0.35);
			text-shadow: 0 1px 0 nth($c, 3);
		}
	}
}
</style>
