import { CLAN_EGG_RANKS, type ClanEggRank } from '@dinorpg/core/models/clan/clanEgg.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import type { FightStep } from '@dinorpg/core/models/fight/fightStep.js';
import { describe, expect, it } from 'vitest';

import { calculateFightBetweenPlayers } from '../../src/Fight/Service/fight.service.js';
import { CLAN_BATTLE_RULES, type DinozToGetFighter, STANDARD_PVP_RULES } from '../../src/utils/fight/fight.mapper.js';

const place = PlaceEnum.DINOVILLE;
const seeds = Array.from({ length: 40 }, (_, i) => `clan-egg-perks-${i}`);

const dinoz = (
	id: number,
	rank: ClanEggRank | null = null,
	life = 100,
	used?: { revive: boolean; shield: boolean }
): DinozToGetFighter => ({
	id,
	userId: `player-${id}`,
	name: `Fixture ${id}`,
	level: 20,
	life,
	maxLife: 100,
	nbrUpFire: 4,
	nbrUpWood: 4,
	nbrUpWater: 4,
	nbrUpLightning: 4,
	nbrUpAir: 4,
	display: 'st00000000000000',
	items: [],
	skills: [],
	status: [],
	catches: [],
	clanEggRank: rank,
	...(used ? { clanWarUse: used } : {})
});

const fight = (rules: typeof CLAN_BATTLE_RULES, a: DinozToGetFighter[], b: DinozToGetFighter[], seed: string) =>
	calculateFightBetweenPlayers(rules, a, false, b, false, place, undefined, seed);

const auras = (steps: FightStep[], fid: number, color: string) =>
	steps.filter(step => step.action === 'aura' && step.fid === fid && step.color === color).length;

describe('Clan Championship egg ranks in fights', () => {
	it('work outside clan battles too', () => {
		let compared = 0;
		for (const seed of seeds) {
			const firstHit = (rank: ClanEggRank | null) =>
				fight(STANDARD_PVP_RULES, [dinoz(1)], [dinoz(2, rank)], seed).steps.find(
					step => step.action === 'hit' && step.target.id === 2 && step.damage
				);
			const plain = firstHit(null);
			const armored = firstHit('F');
			if (plain?.action !== 'hit' || armored?.action !== 'hit' || !plain.damage || plain.damage < 2) continue;
			expect(armored.damage).toBe(plain.damage - 1);
			compared++;
		}
		expect(compared).toBeGreaterThan(5);
		// The once-per-fight revive of rank A works in an ordinary fight as well.
		const revived = seeds.some(
			seed => fight(STANDARD_PVP_RULES, [dinoz(1, 'A', 30)], [dinoz(2), dinoz(3)], seed).attackers[0].clanPerksUsed?.revive
		);
		expect(revived).toBe(true);
	});

	it('never break a fight, whatever the ranks on both sides', () => {
		for (const seed of seeds) {
			const ranks = [...CLAN_EGG_RANKS];
			const a = ranks.slice(0, 5).map((rank, i) => dinoz(10 + i, rank, 60 + i * 10));
			const b = ranks.slice(4).map((rank, i) => dinoz(20 + i, rank, 60 + i * 10));
			const result = fight(CLAN_BATTLE_RULES, a, b, seed);
			for (const fighter of [...result.attackers, ...result.defenders]) {
				expect(fighter.hpLost).toBeGreaterThanOrEqual(0);
			}
		}
	});

	it('F takes 1 less damage from the first hit it receives', () => {
		let compared = 0;
		for (const seed of seeds) {
			const firstHit = (rank: ClanEggRank | null) =>
				fight(CLAN_BATTLE_RULES, [dinoz(1)], [dinoz(2, rank)], seed).steps.find(
					step => step.action === 'hit' && step.target.id === 2 && step.damage
				);
			const plain = firstHit(null);
			const armored = firstHit('F');
			if (plain?.action !== 'hit' || armored?.action !== 'hit' || !plain.damage || plain.damage < 2) continue;
			expect(armored.damage).toBe(plain.damage - 1);
			compared++;
		}
		expect(compared).toBeGreaterThan(5);
	});

	it('D, C and S trigger now and then', () => {
		const count = (rank: ClanEggRank, test: (steps: FightStep[]) => number) =>
			seeds.reduce((sum, seed) => sum + test(fight(CLAN_BATTLE_RULES, [dinoz(1, rank)], [dinoz(2), dinoz(3)], seed).steps), 0);
		expect(count('D', steps => auras(steps, 1, '0xFF7A1A'))).toBeGreaterThan(0);
		expect(count('C', steps => auras(steps, 1, '0xD0243C'))).toBeGreaterThan(0);
		expect(
			count('S', steps => steps.filter(s => s.action === 'addStatus' && s.status === FightStatus.STUNNED).length)
		).toBeGreaterThan(0);
		// Without the rank, never
		expect(count('F', steps => auras(steps, 1, '0xFF7A1A') + auras(steps, 1, '0xD0243C'))).toBe(0);
	});

	it('A comes back once per war', () => {
		let revived = 0;
		for (const seed of seeds) {
			const result = fight(CLAN_BATTLE_RULES, [dinoz(1, 'A', 30)], [dinoz(2), dinoz(3)], seed);
			if (result.attackers[0].clanPerksUsed?.revive) {
				revived++;
				expect(auras(result.steps, 1, '0xFFD24A')).toBe(1);
			}
			const spent = fight(
				CLAN_BATTLE_RULES,
				[dinoz(1, 'A', 30, { revive: true, shield: false })],
				[dinoz(2), dinoz(3)],
				seed
			);
			expect(spent.attackers[0].clanPerksUsed).toBeUndefined();
		}
		expect(revived).toBeGreaterThan(0);
	});

	it('SS calls 5 korgons that take hits for it, once per war', () => {
		let shielded = 0;
		for (const seed of seeds) {
			const result = fight(CLAN_BATTLE_RULES, [dinoz(1, 'SS')], [dinoz(2), dinoz(3)], seed);
			const korgons = result.fighters.filter(f => f.name === 'rkrgns').map(f => f.id);
			if (result.attackers[0].clanPerksUsed?.shield) {
				shielded++;
				expect(korgons).toHaveLength(5);
				// The korgons never attack
				expect(result.steps.some(s => s.action === 'hit' && korgons.includes(s.fighter.id))).toBe(false);
			} else {
				expect(korgons).toHaveLength(0);
			}
			const spent = fight(
				CLAN_BATTLE_RULES,
				[dinoz(1, 'SS', 100, { revive: false, shield: true })],
				[dinoz(2), dinoz(3)],
				seed
			);
			expect(spent.fighters.some(f => f.name === 'rkrgns')).toBe(false);
		}
		expect(shielded).toBeGreaterThan(0);
	});
});
