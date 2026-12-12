import { performance } from 'node:perf_hooks';

import { ElementType } from '@dinorpg/core/models/enums/ElementType.js';
import { PlaceEnum } from '@dinorpg/core/models/enums/PlaceEnum.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import { FightOutcome, FightProcessResult } from '@dinorpg/core/models/fight/fightResult.js';
import { FightStatus } from '@dinorpg/core/models/fight/fightStatus.js';
import { FightStep, PrepareStep } from '@dinorpg/core/models/fight/fightStep.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';
import { Skill, skillList } from '@dinorpg/core/models/skills/skillList.js';

import { calculateFightVsMonsters } from '../../src/utils/fight/calculateFightVsMonsters.js';
import type { DinozToGetFighter } from '../../src/utils/fight/fight.mapper.js';
import { buildCombatTeam, SyntheticCombatProfile } from './syntheticProfiles.js';

export const FIGHT_METRICS_VERSION = 's2-v1';

export type CombatSide = 'attack' | 'defense';

export interface InitialCombatantIdentity {
	id: number;
	side: CombatSide;
	role: 'dinoz' | 'ally' | 'monster';
}

export interface EffectiveHitMetric {
	attackerId: number;
	targetId: number;
	attackerSide: CombatSide;
	targetSide: CombatSide;
	effectiveHpDamage: number;
	attackSkill: Skill | null;
	targetWasFlying: boolean;
	attackerWasFlying: boolean;
}

export interface FlightTransitionMetric {
	fighterId: number;
	transition: 'takeoff' | 'landing';
	skill: Skill | null;
	confidence: 'correlated-announcement' | 'status-only';
}

export interface CombatantMetric {
	id: number;
	name: string;
	type: FighterType;
	side: CombatSide;
	role: InitialCombatantIdentity['role'] | 'reinforcement';
	startingHp: number;
	finalHp: number;
	finalHpSource: 'dinoz-result' | 'history-replay';
	netHpLoss: number;
	effectiveHpDamageReceived: number;
	effectiveHpHealed: number;
	deaths: number;
	resurrections: number;
	finalState: 'surviving' | 'defeated' | 'left-field';
	initial: boolean;
}

export interface FightMetrics {
	version: typeof FIGHT_METRICS_VERSION;
	deterministic: {
		seed: string;
		profile: { id: SyntheticCombatProfile['id']; version: string; fingerprint: string };
		outcome: keyof typeof FightOutcome;
		stepCount: number;
		turnCount: number;
		initialComposition: Record<CombatSide, CombatantMetric[]>;
		combatants: CombatantMetric[];
		initialMinimouks: CombatantMetric[];
		mouktiz: {
			announcements: number;
			activationSteps: number;
			effectiveInvocations: number;
			invokedMinimouks: CombatantMetric[];
			invokedSurviving: number;
			invokedDefeated: number;
			invokedLeftField: number;
		};
		mantooze: {
			healGroupAnnouncements: number;
			healGroupActivationSteps: number;
			effectiveHealGroupHp: number;
			lastBreathAnnouncements: number;
			effectiveResurrections: number;
		};
		flight: {
			flyingStatusAdds: number;
			flyingStatusRemovals: number;
			transitions: FlightTransitionMetric[];
			hitsAgainstFlying: EffectiveHitMetric[];
			antiAirPotentialSkills: Skill[];
			antiAirPotentialCombatants: { id: number; skills: Skill[] }[];
			antiAirPotential: boolean;
			antiAirVerified: boolean;
		};
		effectiveDamage: {
			directHitHpDamageBySide: Record<CombatSide, number>;
			unattributedHpLoss: number;
			healingHpRecovered: number;
		};
	};
	performance: {
		executionDurationMs: number | null;
	};
}

const sideFor = (attacker: boolean): CombatSide => (attacker ? 'attack' : 'defense');

const zeroBySide = (): Record<CombatSide, number> => ({ attack: 0, defense: 0 });

const getPrepareStep = (steps: FightStep[]): PrepareStep | undefined =>
	steps.find((step): step is PrepareStep => step.action === 'prepare');

const getInitialIds = (prepare: PrepareStep | undefined): Set<number> => {
	if (!prepare) return new Set();
	return new Set([...prepare.dinozList, ...prepare.monsterList].map(fighter => fighter.fid));
};

const getFinalDinozHp = (result: FightProcessResult): Map<number, number> =>
	new Map([...result.attackers, ...result.defenders].map(fighter => [fighter.dinozId, Math.max(0, fighter.hpLost)]));

const getSkillCount = (steps: FightStep[], skill: Skill, action: 'skillAnnounce' | 'skillActivate') =>
	steps.filter(step => step.action === action && step.skill === skill).length;

const isDamageAmount = (value: number | null | undefined): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * Extracts deterministic results from the fight result and event history.
 * Duration is deliberately stored outside the deterministic projection.
 */
export const extractFightMetrics = (params: {
	result: FightProcessResult;
	profile: SyntheticCombatProfile;
	initialRoster: InitialCombatantIdentity[];
	executionDurationMs?: number;
}): FightMetrics => {
	const { result, profile } = params;
	const initialById = new Map(params.initialRoster.map(fighter => [fighter.id, fighter]));
	const initialIds = new Set(initialById.keys());
	const prepare = getPrepareStep(result.steps);
	const recaps = new Map(result.fighters.map(fighter => [fighter.id, fighter]));
	const finalDinozHpLost = getFinalDinozHp(result);
	const hp = new Map(result.fighters.map(fighter => [fighter.id, fighter.startingHp]));
	const effectiveDamageReceived = new Map<number, number>();
	const effectiveHealing = new Map<number, number>();
	const deathCounts = new Map<number, number>();
	const resurrectionCounts = new Map<number, number>();
	const leftField = new Set<number>();
	const deadAwaitingRecovery = new Set<number>();
	const flying = new Set<number>();
	const effectiveHits: EffectiveHitMetric[] = [];
	const flightTransitions: FlightTransitionMetric[] = [];
	const directDamageBySide = zeroBySide();
	let unattributedHpLoss = 0;
	let healingHpRecovered = 0;
	let healGroupAnnouncements = 0;
	let healGroupActivationSteps = 0;
	let lastBreathAnnouncements = 0;
	let effectiveHealGroupHp = 0;
	let healGroupEventActive = false;
	let pendingMouktizSummon: { attackerId: number; side: CombatSide; activated: boolean } | undefined;
	let pendingFlightSkill: Skill | undefined;
	let effectiveInvocations = 0;
	const effectiveInvocationIds = new Set<number>();
	let flyingStatusAdds = 0;
	let flyingStatusRemovals = 0;

	for (const fighter of params.initialRoster) {
		const recap = recaps.get(fighter.id);
		if (!recap) continue;
		// Initial flying status comes from PrepareStep because it has no separate addStatus event.
		const statusList = [...(prepare?.dinozList ?? []), ...(prepare?.monsterList ?? [])].find(
			entry => entry.fid === fighter.id
		)?.statusList;
		if (statusList?.includes(FightStatus.FLYING)) flying.add(fighter.id);
	}

	const applyDirectHit = (
		attackerId: number,
		targetId: number,
		damage: number | null | undefined,
		attackSkill: Skill | null
	) => {
		if (!isDamageAmount(damage)) return;
		const targetHp = hp.get(targetId);
		const attacker = recaps.get(attackerId);
		const target = recaps.get(targetId);
		if (targetHp === undefined || !attacker || !target) return;
		const effectiveHpDamage = Math.min(targetHp, damage);
		hp.set(targetId, targetHp - effectiveHpDamage);
		effectiveDamageReceived.set(targetId, (effectiveDamageReceived.get(targetId) ?? 0) + effectiveHpDamage);
		const attackerSide = sideFor(attacker.attacker);
		const targetSide = sideFor(target.attacker);
		directDamageBySide[attackerSide] += effectiveHpDamage;
		if (flying.has(targetId)) {
			effectiveHits.push({
				attackerId,
				targetId,
				attackerSide,
				targetSide,
				effectiveHpDamage,
				attackSkill,
				targetWasFlying: true,
				attackerWasFlying: flying.has(attackerId)
			});
		}
	};

	for (const step of result.steps) {
		if (
			healGroupEventActive &&
			step.action !== 'heal' &&
			!(step.action === 'skillActivate' && step.skill === Skill.M_HEAL_GROUP)
		) {
			healGroupEventActive = false;
		}
		switch (step.action) {
			case 'skillAnnounce': {
				pendingFlightSkill =
					step.skill === Skill.M_FRUKOPTER_FLIGHT || step.skill === Skill.M_TORNADO ? step.skill : undefined;
				if (step.skill === Skill.M_HEAL_GROUP) {
					healGroupAnnouncements++;
					healGroupEventActive = true;
				}
				if (step.skill === Skill.M_LAST_BREATH) lastBreathAnnouncements++;
				if (step.skill === Skill.M_MOUKTIZ_SUMMON) {
					const actor = recaps.get(step.fid);
					pendingMouktizSummon = actor
						? { attackerId: step.fid, side: sideFor(actor.attacker), activated: false }
						: undefined;
				} else {
					pendingMouktizSummon = undefined;
				}
				break;
			}
			case 'skillActivate': {
				if (step.skill === Skill.M_HEAL_GROUP) healGroupActivationSteps++;
				if (step.skill === Skill.M_MOUKTIZ_SUMMON) {
					const actor = recaps.get(step.fid);
					pendingMouktizSummon = actor
						? { attackerId: step.fid, side: sideFor(actor.attacker), activated: true }
						: undefined;
				}
				for (const target of step.targets) {
					const actor = recaps.get(step.fid);
					const recipient = recaps.get(target.tid);
					if (!actor || !recipient || !isDamageAmount(target.damages)) continue;
					if (actor.attacker === recipient.attacker) {
						const before = hp.get(target.tid);
						const recipientRecap = recaps.get(target.tid);
						if (before === undefined || !recipientRecap) continue;
						const recovered = Math.min(target.damages, Math.max(0, recipientRecap.startingHp - before));
						hp.set(target.tid, before + recovered);
						effectiveHealing.set(target.tid, (effectiveHealing.get(target.tid) ?? 0) + recovered);
						healingHpRecovered += recovered;
						if (healGroupEventActive) effectiveHealGroupHp += recovered;
						if (recovered > 0 && deadAwaitingRecovery.has(target.tid)) {
							resurrectionCounts.set(target.tid, (resurrectionCounts.get(target.tid) ?? 0) + 1);
							deadAwaitingRecovery.delete(target.tid);
						}
					} else {
						applyDirectHit(step.fid, target.tid, target.damages, step.skill);
					}
				}
				break;
			}
			case 'arrive': {
				const newcomer = recaps.get(step.fid);
				if (
					pendingMouktizSummon &&
					pendingMouktizSummon.activated &&
					!initialIds.has(step.fid) &&
					newcomer?.name === monsterList[Monster.MINIMOUK_2].name &&
					newcomer.attacker === (pendingMouktizSummon.side === 'attack')
				) {
					effectiveInvocations++;
					effectiveInvocationIds.add(step.fid);
					pendingMouktizSummon = undefined;
				} else if (pendingMouktizSummon?.activated) {
					pendingMouktizSummon = undefined;
				}
				break;
			}
			case 'hit':
				applyDirectHit(step.fighter.id, step.target.id, step.damage, step.skill ?? null);
				break;
			case 'looseHp': {
				const before = hp.get(step.fid);
				if (before === undefined || !isDamageAmount(step.hp)) break;
				const effective = Math.min(before, step.hp);
				hp.set(step.fid, before - effective);
				effectiveDamageReceived.set(step.fid, (effectiveDamageReceived.get(step.fid) ?? 0) + effective);
				unattributedHpLoss += effective;
				break;
			}
			case 'heal': {
				const before = hp.get(step.fighter.id);
				const recap = recaps.get(step.fighter.id);
				if (before === undefined || !recap || !isDamageAmount(step.hp)) break;
				const recovered = Math.min(step.hp, Math.max(0, recap.startingHp - before));
				hp.set(step.fighter.id, before + recovered);
				effectiveHealing.set(step.fighter.id, (effectiveHealing.get(step.fighter.id) ?? 0) + recovered);
				healingHpRecovered += recovered;
				if (healGroupEventActive) effectiveHealGroupHp += recovered;
				if (recovered > 0 && deadAwaitingRecovery.has(step.fighter.id)) {
					resurrectionCounts.set(step.fighter.id, (resurrectionCounts.get(step.fighter.id) ?? 0) + 1);
					deadAwaitingRecovery.delete(step.fighter.id);
				}
				break;
			}
			case 'death': {
				const id = step.fighter.id;
				const before = hp.get(id);
				if (before !== undefined && before > 0) {
					effectiveDamageReceived.set(id, (effectiveDamageReceived.get(id) ?? 0) + before);
					unattributedHpLoss += before;
					hp.set(id, 0);
				}
				deathCounts.set(id, (deathCounts.get(id) ?? 0) + 1);
				deadAwaitingRecovery.add(id);
				break;
			}
			case 'leave':
				leftField.add(step.fighter.id);
				break;
			case 'addStatus':
				if (step.status === FightStatus.FLYING) {
					flying.add(step.fighter.id);
					flyingStatusAdds++;
					flightTransitions.push({
						fighterId: step.fighter.id,
						transition: 'takeoff',
						skill: pendingFlightSkill ?? null,
						confidence: pendingFlightSkill ? 'correlated-announcement' : 'status-only'
					});
					pendingFlightSkill = undefined;
				}
				break;
			case 'removeStatus':
				if (step.status === FightStatus.FLYING) {
					flying.delete(step.fighter.id);
					flyingStatusRemovals++;
					flightTransitions.push({
						fighterId: step.fighter.id,
						transition: 'landing',
						skill: pendingFlightSkill ?? null,
						confidence: pendingFlightSkill ? 'correlated-announcement' : 'status-only'
					});
					pendingFlightSkill = undefined;
				}
				break;
			default:
				break;
		}
	}

	const combatants: CombatantMetric[] = result.fighters.map(fighter => {
		const initial = initialById.get(fighter.id);
		const sourceHpLost = fighter.type === FighterType.DINOZ ? finalDinozHpLost.get(fighter.id) : undefined;
		const replayHp = hp.get(fighter.id) ?? fighter.startingHp;
		const finalHp = sourceHpLost === undefined ? replayHp : Math.max(0, fighter.startingHp - sourceHpLost);
		const finalState: CombatantMetric['finalState'] =
			finalHp <= 0 ? 'defeated' : leftField.has(fighter.id) ? 'left-field' : 'surviving';
		return {
			id: fighter.id,
			name: fighter.name,
			type: fighter.type,
			side: sideFor(fighter.attacker),
			role: initial?.role ?? 'reinforcement',
			startingHp: fighter.startingHp,
			finalHp,
			finalHpSource: sourceHpLost === undefined ? 'history-replay' : 'dinoz-result',
			netHpLoss: fighter.startingHp - finalHp,
			effectiveHpDamageReceived: effectiveDamageReceived.get(fighter.id) ?? 0,
			effectiveHpHealed: effectiveHealing.get(fighter.id) ?? 0,
			deaths: deathCounts.get(fighter.id) ?? 0,
			resurrections: resurrectionCounts.get(fighter.id) ?? 0,
			finalState,
			initial: initial !== undefined
		};
	});
	const combatantsById = new Map(combatants.map(fighter => [fighter.id, fighter]));
	const initialComposition: Record<CombatSide, CombatantMetric[]> = { attack: [], defense: [] };
	for (const identity of params.initialRoster) {
		const metric = combatantsById.get(identity.id);
		if (metric)
			initialComposition[identity.side].push({ ...metric, side: identity.side, role: identity.role, initial: true });
	}
	const initialMinimouks = combatants.filter(
		fighter =>
			fighter.initial &&
			(fighter.name === monsterList[Monster.MINIMOUK].name || fighter.name === monsterList[Monster.MINIMOUK_2].name)
	);
	const invokedMinimouks = combatants.filter(
		fighter => effectiveInvocationIds.has(fighter.id) && fighter.name === monsterList[Monster.MINIMOUK_2].name
	);
	const antiAirPotentialSkills = [...new Set(profile.members.flatMap(member => member.skillIds))].filter(
		(skill): skill is Skill => skill === Skill.SAUT || skill === Skill.MAITRE_LEVITATEUR
	);
	const attackDinoz = params.initialRoster.filter(fighter => fighter.side === 'attack' && fighter.role === 'dinoz');
	const teamLevitator = profile.members.some(member => member.skillIds.includes(Skill.MAITRE_LEVITATEUR));
	const antiAirPotentialCombatants = profile.members.flatMap((member, index) => {
		const fighter = attackDinoz[index];
		if (!fighter) return [];
		const skills: Skill[] = [];
		if (member.skillIds.includes(Skill.SAUT)) skills.push(Skill.SAUT);
		if (teamLevitator && member.skillIds.includes(Skill.MAITRE_LEVITATEUR)) skills.push(Skill.MAITRE_LEVITATEUR);
		else if (teamLevitator && skills.length === 0) skills.push(Skill.MAITRE_LEVITATEUR);
		return skills.length > 0 ? [{ id: fighter.id, skills }] : [];
	});
	const antiAirPotentialIds = new Set(antiAirPotentialCombatants.map(fighter => fighter.id));
	const outcomeName = FightOutcome[result.outcome] as keyof typeof FightOutcome;

	return {
		version: FIGHT_METRICS_VERSION,
		deterministic: {
			seed: result.seed,
			profile: { id: profile.id, version: profile.version, fingerprint: profile.fingerprint },
			outcome: outcomeName,
			stepCount: result.steps.length,
			turnCount: result.steps.filter(step => step.action === 'newTurn').length,
			initialComposition,
			combatants,
			initialMinimouks,
			mouktiz: {
				announcements: getSkillCount(result.steps, Skill.M_MOUKTIZ_SUMMON, 'skillAnnounce'),
				activationSteps: getSkillCount(result.steps, Skill.M_MOUKTIZ_SUMMON, 'skillActivate'),
				effectiveInvocations,
				invokedMinimouks,
				invokedSurviving: invokedMinimouks.filter(fighter => fighter.finalState === 'surviving').length,
				invokedDefeated: invokedMinimouks.filter(fighter => fighter.finalState === 'defeated').length,
				invokedLeftField: invokedMinimouks.filter(fighter => fighter.finalState === 'left-field').length
			},
			mantooze: {
				healGroupAnnouncements,
				healGroupActivationSteps,
				effectiveHealGroupHp,
				lastBreathAnnouncements,
				effectiveResurrections: [...resurrectionCounts.values()].reduce((sum, value) => sum + value, 0)
			},
			flight: {
				flyingStatusAdds,
				flyingStatusRemovals,
				transitions: flightTransitions,
				hitsAgainstFlying: effectiveHits,
				antiAirPotentialSkills,
				antiAirPotentialCombatants,
				antiAirPotential: antiAirPotentialSkills.length > 0,
				antiAirVerified:
					antiAirPotentialSkills.length > 0 &&
					effectiveHits.some(
						hit => hit.attackerSide === 'attack' && antiAirPotentialIds.has(hit.attackerId) && !hit.attackerWasFlying
					)
			},
			effectiveDamage: {
				directHitHpDamageBySide: directDamageBySide,
				unattributedHpLoss,
				healingHpRecovered
			}
		},
		performance: {
			executionDurationMs:
				typeof params.executionDurationMs === 'number' && Number.isFinite(params.executionDurationMs)
					? params.executionDurationMs
					: null
		}
	};
};

export const runSyntheticProfileFight = (
	profile: SyntheticCombatProfile,
	monsters: Monster[],
	seed: string,
	options?: { place?: PlaceEnum; firstDinozId?: number }
) => {
	const team: DinozToGetFighter[] = buildCombatTeam(profile, options?.firstDinozId ?? 100_000);
	const clonedMonsters = monsters.map(monster => ({
		...monsterList[monster],
		elements: { ...monsterList[monster].elements },
		skills: monsterList[monster].skills ? [...monsterList[monster].skills] : undefined,
		zones: [...monsterList[monster].zones]
	}));
	const started = performance.now();
	const result = calculateFightVsMonsters(
		team,
		{ id: `synthetic-${profile.id}`, cooker: false },
		options?.place ?? PlaceEnum.PORT_MONSTRUEUX,
		clonedMonsters,
		seed
	);
	const executionDurationMs = performance.now() - started;
	const prepare = getPrepareStep(result.steps);
	const recaps = new Map(result.fighters.map(fighter => [fighter.id, fighter]));
	const dinozIds = new Set(team.map(fighter => fighter.id));
	const initialRoster: InitialCombatantIdentity[] = [
		...team.map(fighter => ({ id: fighter.id, side: 'attack' as const, role: 'dinoz' as const })),
		...[...(prepare?.dinozList ?? []), ...(prepare?.monsterList ?? [])]
			.map(fighter => fighter.fid)
			.filter(id => !dinozIds.has(id))
			.map(id => ({ id, side: 'defense' as const, role: 'monster' as const }))
			.filter(
				(fighter, index, values) =>
					values.findIndex(value => value.id === fighter.id) === index && recaps.has(fighter.id)
			)
	];
	return {
		result,
		metrics: extractFightMetrics({ result, profile, initialRoster, executionDurationMs })
	};
};
