import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { FightOutcome, FightProcessResult, FightStats } from '@dinorpg/core/models/fight/fightResult.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import { FightStep } from '@dinorpg/core/models/fight/fightStep.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill } from '@dinorpg/core/models/skills/skillList.js';
import { describe, expect, it, vi } from 'vitest';

import { createXorShift32 } from '../../src/utils/prng.js';
import { extractFightMetrics, FIGHT_METRICS_VERSION, runSyntheticProfileFight } from '../../tools/sim/combatMetrics.js';
import { generateSyntheticProfiles } from '../../tools/sim/syntheticProfiles.js';

const emptyStats = (): FightStats => ({
	startingHp: 0,
	endingHp: 0,
	hpLost: 0,
	hpHealed: 0,
	attacks: 0,
	times_attacked: 0,
	multiHits: 0,
	assaults: 0,
	criticalHits: 0,
	times_assaulted: 0,
	evasions: 0,
	counters: 0,
	poisoned: 0,
	poison_damage: 0,
	times_poisoned: 0,
	burn_damage: 0,
	reinforcements: 0,
	petrified: 0,
	elements: {
		[ElementType.FIRE]: { damage_dealt: 0, attacks: 0, damage_received: 0, defenses: 0 },
		[ElementType.WOOD]: { damage_dealt: 0, attacks: 0, damage_received: 0, defenses: 0 },
		[ElementType.WATER]: { damage_dealt: 0, attacks: 0, damage_received: 0, defenses: 0 },
		[ElementType.LIGHTNING]: { damage_dealt: 0, attacks: 0, damage_received: 0, defenses: 0 },
		[ElementType.AIR]: { damage_dealt: 0, attacks: 0, damage_received: 0, defenses: 0 },
		[ElementType.VOID]: { damage_dealt: 0, attacks: 0, damage_received: 0, defenses: 0 }
	}
});

const recap = (id: number, name: string, type: FighterType, attacker: boolean, startingHp: number) => ({
	id,
	name,
	type,
	display: undefined,
	attacker,
	maxHp: startingHp,
	startingHp,
	energy: 20,
	maxEnergy: 20,
	energyRecovery: 1
});

const makeFixture = (
	outcome: FightOutcome,
	steps: FightStep[],
	fighters: ReturnType<typeof recap>[]
): FightProcessResult => ({
	seed: 's2-fixture-seed',
	outcome,
	attackers: [{ userId: 'fixture-user', dinozId: 1, hpLost: 0, itemsUsed: [], goldLost: 0, statusGained: [] }],
	defenders: [],
	catches: [],
	steps,
	stats: { attack: emptyStats(), defense: emptyStats() },
	place: PlaceEnum.PORT_MONSTRUEUX,
	fighters
});

const fixturePrepare: FightStep = {
	action: 'prepare',
	dinozList: [{ fid: 1, statusList: [] }],
	monsterList: [{ fid: 2, statusList: [] }]
};

const firstProfile = () => generateSyntheticProfiles().find(profile => profile.id === 'P1')!;
const profileMap = () => new Map(generateSyntheticProfiles().map(profile => [profile.id, profile]));

describe('S2 combat metrics', () => {
	it('extracts victory, defeat, tie, and timeout outcomes without rewriting them', () => {
		const profiles = profileMap();
		const victory = runSyntheticProfileFight(profiles.get('P1')!, [Monster.GOUPIGNON], 's2-outcome-victory-001');
		expect(victory.metrics.deterministic.outcome).toBe('AttackerWin');

		const fixtureFighters = [
			recap(1, 'fixture-dinoz', FighterType.DINOZ, true, 10),
			recap(2, 'fixture-monster', FighterType.MONSTER, false, 10)
		];
		const defeat = makeFixture(
			FightOutcome.DefenderWin,
			[
				fixturePrepare,
				{ action: 'death', fighter: { id: 1, name: 'fixture-dinoz', type: FighterType.DINOZ, attacker: true } }
			],
			fixtureFighters
		);
		defeat.attackers[0].hpLost = 10;
		const tie = makeFixture(
			FightOutcome.Tie,
			[
				fixturePrepare,
				{ action: 'death', fighter: { id: 1, name: 'fixture-dinoz', type: FighterType.DINOZ, attacker: true } },
				{ action: 'death', fighter: { id: 2, name: 'fixture-monster', type: FighterType.MONSTER, attacker: false } }
			],
			fixtureFighters
		);
		tie.attackers[0].hpLost = 10;
		const timeout = makeFixture(
			FightOutcome.Timeout,
			[{ action: 'timeLimit', time: 100 }, { action: 'timeOut', delta: 1 }, fixturePrepare],
			fixtureFighters
		);
		const roster = [
			{ id: 1, side: 'attack' as const, role: 'dinoz' as const },
			{ id: 2, side: 'defense' as const, role: 'monster' as const }
		];
		expect(
			extractFightMetrics({ result: defeat, profile: firstProfile(), initialRoster: roster }).deterministic.outcome
		).toBe('DefenderWin');
		expect(
			extractFightMetrics({ result: tie, profile: firstProfile(), initialRoster: roster }).deterministic.outcome
		).toBe('Tie');
		expect(
			extractFightMetrics({ result: timeout, profile: firstProfile(), initialRoster: roster }).deterministic.outcome
		).toBe('Timeout');
	});

	it('caps effective damage at remaining HP and keeps net loss separate from gross damage', () => {
		const fighters = [
			recap(1, 'fixture-dinoz', FighterType.DINOZ, true, 100),
			recap(2, 'fixture-monster', FighterType.MONSTER, false, 10)
		];
		const steps: FightStep[] = [
			fixturePrepare,
			{
				action: 'hit',
				fighter: { id: 1, name: 'fixture-dinoz', type: FighterType.DINOZ, attacker: true },
				target: { id: 2, name: 'fixture-monster', type: FighterType.MONSTER, attacker: false },
				damage: 25,
				critical: false,
				elements: []
			},
			{ action: 'looseHp', fid: 1, hp: 30, fx: 0 },
			{ action: 'death', fighter: { id: 2, name: 'fixture-monster', type: FighterType.MONSTER, attacker: false } },
			{
				action: 'heal',
				fighter: { id: 2, name: 'fixture-monster', type: FighterType.MONSTER, attacker: false },
				hp: 5,
				fx: 5
			}
		];
		const result = makeFixture(FightOutcome.AttackerWin, steps, fighters);
		result.attackers[0].hpLost = 30;
		result.stats.attack.hpLost = 999; // Aggregate counters are intentionally not trusted as effective damage.
		const metrics = extractFightMetrics({
			result,
			profile: firstProfile(),
			initialRoster: [
				{ id: 1, side: 'attack', role: 'dinoz' },
				{ id: 2, side: 'defense', role: 'monster' }
			]
		}).deterministic;
		expect(metrics.effectiveDamage.directHitHpDamageBySide.attack).toBe(10);
		expect(metrics.effectiveDamage.unattributedHpLoss).toBe(30);
		expect(metrics.effectiveDamage.healingHpRecovered).toBe(5);
		expect(metrics.combatants.find(fighter => fighter.id === 1)?.netHpLoss).toBe(30);
		expect(metrics.combatants.find(fighter => fighter.id === 2)?.finalHp).toBe(5);
		expect(metrics.combatants.find(fighter => fighter.id === 2)?.resurrections).toBe(1);
	});

	it('separates announcements from successful Mouktiz invocations and initial Minimouks', () => {
		const profile = profileMap().get('P6')!;
		const fight = runSyntheticProfileFight(profile, [Monster.MOUKTIZ], 's1-coverage-001');
		const metrics = fight.metrics.deterministic;
		expect(metrics.mouktiz.announcements).toBeGreaterThan(0);
		expect(metrics.mouktiz.activationSteps).toBeGreaterThan(0);
		expect(metrics.mouktiz.effectiveInvocations).toBeGreaterThan(0);
		expect(metrics.mouktiz.invokedMinimouks.length).toBe(metrics.mouktiz.effectiveInvocations);
		expect(metrics.mouktiz.invokedMinimouks.every(fighter => fighter.initial === false)).toBe(true);
		expect(metrics.initialMinimouks).toEqual([]);
		expect(new Set(fight.result.fighters.map(fighter => fighter.id)).size).toBe(fight.result.fighters.length);
		const withInitialMinimouk = runSyntheticProfileFight(
			profile,
			[Monster.MINIMOUK, Monster.MOUKTIZ],
			's1-coverage-initial-minimouk-001'
		);
		expect(withInitialMinimouk.metrics.deterministic.initialMinimouks).toHaveLength(1);
		expect(withInitialMinimouk.metrics.deterministic.initialMinimouks[0].role).toBe('monster');
	});

	it('does not count an announcement, an unrelated arrival, or a resurrection as Mouktiz summons', () => {
		const fighters = [
			recap(1, 'fixture-dinoz', FighterType.DINOZ, true, 100),
			recap(2, 'mosqui', FighterType.MONSTER, false, 10),
			recap(3, monsterList[Monster.MINIMOUK_2].name, FighterType.REINFORCEMENT, false, 5)
		];
		const result = makeFixture(
			FightOutcome.DefenderWin,
			[
				fixturePrepare,
				{ action: 'skillAnnounce', fid: 2, skill: Skill.M_MOUKTIZ_SUMMON },
				{ action: 'arrive', fid: 3 },
				{
					action: 'death',
					fighter: { id: 3, name: fighters[2].name, type: FighterType.REINFORCEMENT, attacker: false }
				},
				{
					action: 'heal',
					fighter: { id: 3, name: fighters[2].name, type: FighterType.REINFORCEMENT, attacker: false },
					hp: 1,
					fx: 5
				}
			],
			fighters
		);
		const metrics = extractFightMetrics({
			result,
			profile: firstProfile(),
			initialRoster: [
				{ id: 1, side: 'attack', role: 'dinoz' },
				{ id: 2, side: 'defense', role: 'monster' }
			]
		}).deterministic;
		expect(metrics.mouktiz.announcements).toBe(1);
		expect(metrics.mouktiz.activationSteps).toBe(0);
		expect(metrics.mouktiz.effectiveInvocations).toBe(0);
		expect(metrics.mouktiz.invokedMinimouks).toEqual([]);
	});

	it('records Mantooze heal announcements, effective recovery, poison announcements, and real revivals', () => {
		vi.spyOn(Math, 'random').mockImplementation(createXorShift32(1));
		const fight = runSyntheticProfileFight(
			profileMap().get('P6')!,
			[Monster.MANTOOZE, Monster.MANTOOZE],
			's1-coverage-003'
		);
		const metrics = fight.metrics.deterministic.mantooze;
		expect(metrics.healGroupAnnouncements).toBeGreaterThan(0);
		expect(metrics.effectiveHealGroupHp).toBeGreaterThan(0);
		expect(metrics.lastBreathAnnouncements).toBeGreaterThan(0);
		expect(metrics.effectiveResurrections).toBeGreaterThan(0);
		for (const fighter of fight.metrics.deterministic.combatants.filter(candidate => candidate.resurrections > 0)) {
			expect(fighter.deaths).toBeGreaterThanOrEqual(fighter.resurrections);
		}
	});

	it('distinguishes anti-air potential from observed hits while a target remains airborne', () => {
		const profiles = profileMap();
		for (const profileId of ['P2', 'P4', 'X1'] as const) {
			const fight = runSyntheticProfileFight(
				profiles.get(profileId)!,
				[Monster.FRUKOPTER, Monster.WOLF, Monster.PIRA],
				's1-coverage-001'
			);
			const flight = fight.metrics.deterministic.flight;
			expect(flight.antiAirPotential).toBe(true);
			expect(flight.antiAirPotentialSkills).toContain(Skill.SAUT);
			expect(flight.flyingStatusAdds).toBeGreaterThan(0);
			expect(flight.hitsAgainstFlying.some(hit => hit.attackerSide === 'attack' && hit.effectiveHpDamage > 0)).toBe(
				true
			);
			expect(flight.antiAirVerified).toBe(true);
			expect(flight.transitions.some(transition => transition.skill === Skill.M_FRUKOPTER_FLIGHT)).toBe(true);
		}
	});

	it('counts flight status removals and only marks attacks made before the target lands', () => {
		const fighters = [
			recap(1, 'fixture-dinoz', FighterType.DINOZ, true, 100),
			recap(2, 'frukopter', FighterType.MONSTER, false, 20)
		];
		const steps: FightStep[] = [
			fixturePrepare,
			{
				action: 'addStatus',
				fighter: { id: 2, name: 'frukopter', type: FighterType.MONSTER, attacker: false },
				status: FightStatus.FLYING
			},
			{
				action: 'hit',
				fighter: { id: 1, name: 'fixture-dinoz', type: FighterType.DINOZ, attacker: true },
				target: { id: 2, name: 'frukopter', type: FighterType.MONSTER, attacker: false },
				damage: 4,
				critical: false,
				elements: []
			},
			{
				action: 'removeStatus',
				fighter: { id: 2, name: 'frukopter', type: FighterType.MONSTER, attacker: false },
				status: FightStatus.FLYING
			},
			{
				action: 'hit',
				fighter: { id: 1, name: 'fixture-dinoz', type: FighterType.DINOZ, attacker: true },
				target: { id: 2, name: 'frukopter', type: FighterType.MONSTER, attacker: false },
				damage: 4,
				critical: false,
				elements: []
			}
		];
		const metrics = extractFightMetrics({
			result: makeFixture(FightOutcome.AttackerWin, steps, fighters),
			profile: firstProfile(),
			initialRoster: [
				{ id: 1, side: 'attack', role: 'dinoz' },
				{ id: 2, side: 'defense', role: 'monster' }
			]
		}).deterministic.flight;
		expect(metrics.flyingStatusAdds).toBe(1);
		expect(metrics.flyingStatusRemovals).toBe(1);
		expect(metrics.hitsAgainstFlying).toHaveLength(1);
		expect(metrics.hitsAgainstFlying[0].effectiveHpDamage).toBe(4);
	});

	it('keeps duration outside deterministic metrics using the same fight result', () => {
		const result = makeFixture(
			FightOutcome.AttackerWin,
			[fixturePrepare],
			[
				recap(1, 'fixture-dinoz', FighterType.DINOZ, true, 10),
				recap(2, 'fixture-monster', FighterType.MONSTER, false, 10)
			]
		);
		const initialRoster = [
			{ id: 1, side: 'attack' as const, role: 'dinoz' as const },
			{ id: 2, side: 'defense' as const, role: 'monster' as const }
		];
		const fast = extractFightMetrics({ result, profile: firstProfile(), initialRoster, executionDurationMs: 1 });
		const slow = extractFightMetrics({ result, profile: firstProfile(), initialRoster, executionDurationMs: 999 });
		expect(fast.deterministic).toEqual(slow.deterministic);
		expect(fast.performance.executionDurationMs).toBe(1);
		expect(slow.performance.executionDurationMs).toBe(999);
	});

	it('keeps runtime duration outside the deterministic metrics and reproduces A-B-A', () => {
		const profiles = profileMap();
		const firstA = runSyntheticProfileFight(profiles.get('P1')!, [Monster.GOUPIGNON], 's2-aba-a').metrics;
		const b = runSyntheticProfileFight(profiles.get('P4')!, [Monster.MANTOOZE], 's2-aba-b').metrics;
		const lastA = runSyntheticProfileFight(profiles.get('P1')!, [Monster.GOUPIGNON], 's2-aba-a').metrics;
		expect(firstA.version).toBe(FIGHT_METRICS_VERSION);
		expect(firstA.deterministic).toEqual(lastA.deterministic);
		expect(firstA.performance.executionDurationMs).not.toBe(b.performance.executionDurationMs);
		expect(firstA.deterministic.seed).toBe('s2-aba-a');
	});
});
