import { createHmac } from 'node:crypto';

import { DinozStatusId } from '@dinorpg/core/models/dinoz/statusList.js';
import { FighterType } from '@dinorpg/core/models/fight/fighterType.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { Boss, bossList } from '@dinorpg/core/models/monster/bossList.js';
import { Monster, monsterList } from '@dinorpg/core/models/monster/monsterList.js';

import type { Prisma } from '../../../../prisma/index.js';
import gameConfig from '../../config/game.config.js';
import { GLOBAL } from '../../context.js';
import { buildDialogContext } from '../../Dialog/Controller/dialog.context.js';
import { getDialogById } from '../../Dialog/Controller/dialog.registry.js';
import { assertMbeginOfferLinkProof } from '../../Dialog/Service/mbeginOfferProof.js';
import {
	canResolveWarFight,
	readWarDialog,
	warDialogUnavailable,
	warFightLink
} from '../../Dialog/Service/monislWarDialog.service.js';
import { getDinozFightDataRequest } from '../../Dinoz/Controller/getDinozFight.controller.js';
import { assertNoActiveMtDungeon } from '../../Dungeon/mtDungeonMembership.js';
import { transitionMonislScenarioTx } from '../../Scenario/Service/monislScenarioState.service.js';
import { withUserGameplayTransaction } from '../../utils/database/userGameplayLock.js';
import type { ProcessDialogFightInput } from '../Schema/fightDialog.schema.js';
import { calculateFightVsMonsters, rewardFightVsMonstersTx } from './fight.service.js';

const grotoxParty = [bossList[Boss.GROTOX], ...Array.from({ length: 3 }, () => monsterList[Monster.FRUTOX_DEFENDER])];
const palaceGuards = Array.from({ length: 5 }, () => monsterList[Monster.VEGETOX_GUARD_2]);
const guardFightTimeout = 1_000;

function grotoxReceiptId(userId: string, dinozId: number, proof: string) {
	const hex = createHmac('sha256', GLOBAL.config.secrets.jwt)
		.update(JSON.stringify(['monisl-grotox-receipt-v1', userId, dinozId, proof]))
		.digest('hex');
	return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

export async function processMonislWarFight(userId: string, input: ProcessDialogFightInput): Promise<FightResult> {
	const { dialogId, phaseId, dinozId, fightProof, autoReequip = false } = input;
	const link = warFightLink(dialogId, phaseId);
	if (!link || !fightProof || !gameConfig.world.activeFeatures.includes('monisl')) warDialogUnavailable();
	return withUserGameplayTransaction(userId, async tx => {
		const dialog = getDialogById(dialogId);
		const context = await buildDialogContext(tx, { userId, dinozId, dialog });
		const grotox = dialogId === 'monisl_grotox_challenge';
		const operationId = grotoxReceiptId(userId, dinozId, fightProof);
		if (grotox) {
			const prior = await tx.directFightReceipt.findUnique({ where: { operationId } });
			if (prior) {
				if (
					prior.userId !== userId ||
					prior.dinozId !== dinozId ||
					prior.autoReequip !== autoReequip ||
					!prior.result ||
					typeof prior.result !== 'object' ||
					!('monislGrotox' in prior.result)
				)
					warDialogUnavailable();
				return prior.result.monislGrotox as unknown as FightResult;
			}
		}

		assertMbeginOfferLinkProof(context, link.phaseId, link.linkId, fightProof);
		const war = await readWarDialog(tx, context);
		if (!war || !canResolveWarFight(dialogId, war)) warDialogUnavailable();
		// A signed choice is tied to this Dinoz. Only eligible members of its normal party join it.
		const user = await getDinozFightDataRequest(dinozId, userId, tx);
		const active = user?.dinoz.find(member => member.id === dinozId && member.userId === userId);
		if (!user || !active) warDialogUnavailable();
		const team = [
			active,
			...user.dinoz.filter(
				member =>
					member.leaderId === active.id &&
					member.userId === userId &&
					member.placeId === active.placeId &&
					member.life > 0 &&
					member.state === null &&
					!member.concentration &&
					!member.canRename &&
					member.status.some(status => status.statusId === DinozStatusId.MONISL)
			)
		];
		await assertNoActiveMtDungeon(
			userId,
			team.map(member => member.id),
			tx
		);
		const monsters = grotox ? grotoxParty : palaceGuards;
		const fight = calculateFightVsMonsters(team, user, active.placeId, monsters, undefined, undefined, {
			canUseCapture: grotox,
			...(grotox ? { scriptedEncounter: 'monisl_grotox' } : { timeout: guardFightTimeout, timeoutVisible: false })
		});
		if (!grotox) {
			return {
				fighters: fight.fighters,
				history: fight.steps,
				goldEarned: 0,
				xpEarned: 0,
				levelUp: false,
				totalHpLost: 0,
				hpLost: [],
				itemsUsed: [],
				result: false,
				place: active.placeId,
				source: 'dialog',
				endText: { type: 'message', text: 'npc.monislWar.guardsEnd' }
			};
		}

		if (fight.grotoxDefeated) {
			const advance = await transitionMonislScenarioTx(tx, userId, {
				expectedStage: 7,
				targetStage: 8,
				operationId: 'j11-grotox-defeated',
				parameters: { receiptId: operationId }
			});
			if (advance.kind !== 'applied') warDialogUnavailable();
		}
		const boss = fight.fighters.find(fighter => fighter.type === FighterType.BOSS && fighter.name === 'frking');
		const reward = await rewardFightVsMonstersTx(tx, team, monsters, fight, active.placeId, user, {
			disableGoldReward: true,
			disableMonsterHuntReward: true,
			autoReequip,
			xpMultiplier: fight.grotoxDefeated ? 1 : 0
		});
		const result: FightResult = {
			...reward,
			result: fight.grotoxDefeated === true,
			source: 'dialog',
			...(boss ? { startText: { type: 'talk', text: 'npc.monislWar.grotoxStart', speakerFid: boss.id } } : {}),
			...(boss && fight.grotoxDefeated
				? { endText: { type: 'talk', text: 'npc.monislWar.grotoxEnd', speakerFid: boss.id } }
				: {})
		};
		const saved = await tx.directFightReceipt.createMany({
			data: {
				operationId,
				userId,
				dinozId,
				autoReequip,
				result: JSON.parse(JSON.stringify({ monislGrotox: result })) as Prisma.InputJsonObject
			},
			skipDuplicates: true
		});
		if (saved.count !== 1) warDialogUnavailable();
		return result;
	});
}
