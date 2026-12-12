<!-- Clan Championship tab of a clan: registration, the group table, the rounds and the finals. -->
<template>
	<div class="championship">
		<DZDisclaimer round help :content="$t('clanBattle.help')" />

		<template v-if="overview">
			<p v-if="!championship" class="status">
				{{ $t('clanBattle.championship.none') }}
				{{ $t('clanBattle.championship.next', { date: date(overview.nextRegistrationAt) }) }}
			</p>
			<template v-else>
				<div class="status">
					<p>{{ phaseText }}</p>
					<p v-if="championship.champion" class="champion">
						{{ $t('clanBattle.championship.champion', { clan: championship.champion.name }) }}
					</p>
					<p v-if="championship.phase === 'finished'">
						{{ $t('clanBattle.championship.next', { date: date(overview.nextRegistrationAt) }) }}
					</p>
					<template v-if="championship.phase === 'registration' && isOwnClan">
						<button
							v-if="championship.viewer.canRegister"
							class="button button--normal"
							type="button"
							:disabled="busy"
							@click="register"
						>
							{{ $t('clanBattle.championship.register') }}
						</button>
						<p v-else-if="championship.viewer.registered" class="ok">
							{{ $t('clanBattle.championship.registered') }}
						</p>
						<p v-else-if="registrationOpen" class="note">{{ $t('clanBattle.championship.officersOnly') }}</p>
					</template>
				</div>

				<!-- The final phases first: once they start they are what matters. -->
				<template v-if="finalRounds.length > 0">
					<h3>{{ $t('clanBattle.championship.finals') }}</h3>
					<div class="bracket">
						<div v-for="round in finalRounds" :key="round.round" class="stage">
							<h4>{{ $t(`clanBattle.championship.stage.${round.stage}`) }}</h4>
							<div class="ties">
								<ChampionshipMatch
									v-for="match in round.matches"
									:key="match.id"
									:match="match"
									:clanId="clanId"
									stacked
								/>
							</div>
						</div>
					</div>
				</template>

				<h3>{{ $t('clanBattle.championship.group') }}</h3>
				<p v-if="championship.standings.length === 0" class="empty">
					{{ $t('clanBattle.championship.noClans') }}
				</p>
				<table v-else class="group">
					<thead>
						<tr>
							<th />
							<th class="name">{{ $t('clanBattle.championship.table.clan') }}</th>
							<th v-for="column in columns" :key="column">{{ $t(`clanBattle.championship.table.${column}`) }}</th>
						</tr>
					</thead>
					<tbody>
						<tr
							v-for="(row, index) in championship.standings"
							:key="row.clanId"
							:class="{ mine: row.clanId === clanId, through: index < finalists && championship.round > 0 }"
						>
							<td>{{ index + 1 }}</td>
							<td class="name">
								<RouterLink :to="{ name: 'ClanChampionship', params: { id: row.clanId } }">{{ row.name }}</RouterLink>
							</td>
							<td>{{ row.played }}</td>
							<td>{{ row.wins }}</td>
							<td>{{ row.draws }}</td>
							<td>{{ row.losses }}</td>
							<td>{{ row.scoreFor - row.scoreAgainst }}</td>
							<td class="points">{{ row.points }}</td>
						</tr>
					</tbody>
				</table>

				<section v-for="round in groupRounds" :key="round.round" class="round">
					<h3>{{ $t('clanBattle.championship.round', { round: round.round }) }}</h3>
					<ChampionshipMatch v-for="match in round.matches" :key="match.id" :match="match" :clanId="clanId" />
				</section>

			</template>
		</template>

	</div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';
import {
	CLAN_CHAMPIONSHIP_FINALISTS,
	type ClanChampionshipMatchView,
	type ClanChampionshipOverview,
	type ClanChampionshipStage,
	type ClanChampionshipView,
	clanChampionshipStage
} from '@dinorpg/core/models/clan/clanChampionship.js';
import { ClanBattleService } from '../../services/clanBattle.service.js';
import { errorHandler } from '../../utils/errorHandler.js';
import DZDisclaimer from '../utils/DZDisclaimer.vue';
import ChampionshipMatch from './ChampionshipMatch.vue';

type Round = { round: number; matches: ClanChampionshipMatchView[] };

export default defineComponent({
	name: 'ClanChampionship',
	components: { ChampionshipMatch, DZDisclaimer },
	data() {
		return {
			overview: null as ClanChampionshipOverview | null,
			busy: false,
			columns: ['played', 'wins', 'draws', 'losses', 'diff', 'points'],
			finalists: CLAN_CHAMPIONSHIP_FINALISTS
		};
	},
	computed: {
		clanId(): number {
			return Number(this.$route.params.id);
		},
		championship(): ClanChampionshipView | null {
			return this.overview?.championship ?? null;
		},
		isOwnClan(): boolean {
			return this.championship?.viewer.clanId === this.clanId;
		},
		registrationOpen(): boolean {
			return !!this.championship && new Date(this.championship.serverTime) < new Date(this.championship.registrationEndAt);
		},
		rounds(): Round[] {
			const rounds = new Map<number, ClanChampionshipMatchView[]>();
			for (const match of this.championship?.matches ?? []) {
				rounds.set(match.round, [...(rounds.get(match.round) ?? []), match]);
			}
			return [...rounds].map(([round, matches]) => ({ round, matches }));
		},
		groupRounds(): Round[] {
			// The round being played first.
			return this.rounds.filter(round => round.round <= (this.championship?.groupRounds ?? 0)).reverse();
		},
		finalRounds(): (Round & { stage: ClanChampionshipStage })[] {
			return this.rounds
				.filter(round => round.round > (this.championship?.groupRounds ?? 0))
				.map(round => ({ ...round, stage: clanChampionshipStage(round.matches.length) }));
		},
		phaseText(): string {
			const championship = this.championship;
			if (!championship) return '';
			const key = 'clanBattle.championship.phase';
			const start = this.date(championship.startAt);
			switch (championship.phase) {
				case 'registration':
					return this.registrationOpen
						? this.$t(`${key}.registration`, { end: this.date(championship.registrationEndAt), start })
						: this.$t(`${key}.waiting`, { start });
				case 'groups':
					return this.$t(`${key}.groups`, { round: championship.round, total: championship.groupRounds });
				case 'finals': {
					const stage = this.finalRounds[this.finalRounds.length - 1]?.stage ?? 'final';
					return this.$t(`${key}.finals`, { stage: this.$t(`clanBattle.championship.stage.${stage}`) });
				}
				default:
					return this.$t(championship.round === 0 ? `${key}.cancelled` : `${key}.finished`);
			}
		}
	},
	watch: {
		'$route.params.id': {
			immediate: true,
			handler() {
				void this.load();
			}
		}
	},
	methods: {
		async load() {
			if (!this.clanId) return;
			try {
				this.overview = await ClanBattleService.getChampionship();
			} catch (e) {
				errorHandler.handle(e, this.$toast);
			}
		},
		async register() {
			if (this.busy) return;
			this.busy = true;
			try {
				this.overview = await ClanBattleService.registerChampionship();
			} catch (e) {
				errorHandler.handle(e, this.$toast);
			} finally {
				this.busy = false;
			}
		},
		date(value: string): string {
			return new Date(value).toLocaleString(this.$i18n.locale, { dateStyle: 'medium', timeStyle: 'short' });
		}
	}
});
</script>

<style lang="scss" scoped>
.championship {
	padding: 6px 8px 10px;
}
h3,
h4 {
	margin: 12px 0 4px;
	color: #a5512d;
	font-family: 'Berlin Sans FB Demi', 'Trebuchet MS', 'Segoe UI', Arial, sans-serif;
	font-variant: small-caps;
	font-weight: bold;
}
h3 {
	font-size: 16px;
	border-bottom: 1px solid #e0b27a;
}
h4 {
	margin: 0 0 4px;
	font-size: 13px;
	text-align: center;
}
.status {
	margin: 8px 0;
	padding: 8px 10px;
	border: 1px solid #c97d49;
	border-radius: 6px;
	background: #fce3bb;
	text-align: center;
	p {
		margin: 2px 0;
	}
	.button {
		margin-top: 6px;
	}
	.champion {
		color: #7b3a1c;
		font-size: 1.1em;
		font-weight: bold;
	}
	.ok {
		color: #2f7d1a;
		font-weight: bold;
	}
	.note {
		font-size: 0.85em;
		font-style: italic;
	}
}
.empty {
	text-align: center;
	font-style: italic;
}
.group {
	width: 100%;
	border-collapse: collapse;
	font-size: 0.9em;
	th,
	td {
		padding: 2px 5px;
		text-align: center;
	}
	th {
		background: #bc693c;
		color: #ffe9a8;
		font-variant: small-caps;
	}
	tbody tr:nth-child(odd) {
		background: #fbe7c4;
	}
	.name {
		width: 100%;
		text-align: left;
		a {
			color: #7b3a1c;
			font-weight: bold;
			text-decoration: none;
			&:hover {
				text-decoration: underline;
			}
		}
	}
	.points {
		font-weight: bold;
	}
	// The clans that would go through to the finals.
	.through td:first-child {
		box-shadow: inset 3px 0 0 #71b703;
	}
	.mine {
		outline: 1px solid #c97d49;
		outline-offset: -1px;
	}
}
.bracket {
	display: flex;
	gap: 8px;
	.stage {
		display: flex;
		flex: 1 1 0;
		flex-direction: column;
		min-width: 0;
	}
	// Each tie sits level with the two it comes from.
	.ties {
		display: flex;
		flex: 1;
		flex-direction: column;
		justify-content: space-around;
		gap: 6px;
	}
}
</style>
