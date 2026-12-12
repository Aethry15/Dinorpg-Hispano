import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import axios from 'axios';

import {
	acknowledgeDirectFightOperation,
	type DirectFightOperation,
	directFightOperationKey,
	newDirectFightOperationId,
	readDirectFightOperation,
	startDirectFightOperation
} from '../utils/fightOperation';
import { readFightReceipt } from '../utils/fightReceiptRecovery';
import { api } from '../utils/http';

export const FightService = {
	hasPendingDirectFight(userId: string, dinozId: number): boolean {
		try {
			return readDirectFightOperation(localStorage, directFightOperationKey(userId, dinozId), dinozId) !== null;
		} catch {
			return false;
		}
	},
	async processFight(
		userId: string,
		dinozId: number,
		autoReequip = false,
		recoverOnly = false,
		beforeFight?: (operation: DirectFightOperation) => Promise<void>
	) {
		const key = directFightOperationKey(userId, dinozId);
		const reserve = () =>
			recoverOnly
				? readDirectFightOperation(localStorage, key, dinozId)
				: startDirectFightOperation(localStorage, key, dinozId, autoReequip, newDirectFightOperationId);
		const operation = navigator.locks ? await navigator.locks.request(key, reserve) : reserve();
		if (!operation) return null;
		if (recoverOnly) {
			const fight = await readFightReceipt({ kind: 'ordinary', dinozId, operationId: operation.operationId });
			return fight ? { fight, operation } : null;
		}
		await beforeFight?.(operation);
		const url = `/fight/${dinozId}`;
		try {
			const fight = await api.put<FightResult>(url, operation);
			return { fight, operation };
		} catch (error) {
			if (axios.isAxiosError<{ code?: string }>(error)) {
				const status = error.response?.status;
				const code = error.response?.data?.code;
				if (status === 409 && code === 'directFightSpecial') {
					// The ordinary request positively confirmed that it made no mutations.
					FightService.acknowledgeFight(userId, operation);
					const fight = await api.put<FightResult>(url, { ...operation, mode: 'special' });
					return { fight, operation: null };
				}
				// These errors are definitive responses to a valid ordinary request.
				if ((status === 400 && code) || (status === 409 && code === 'fightOperationConflict'))
					FightService.acknowledgeFight(userId, operation);
			}
			throw error;
		}
	},
	acknowledgeFight(userId: string, operation: DirectFightOperation): void {
		acknowledgeDirectFightOperation(localStorage, directFightOperationKey(userId, operation.dinozId), operation);
	},
	processDialogFight(
		dinozId: number,
		dialogId: string,
		phaseId: string,
		autoReequip = false,
		fightProof?: string
	): Promise<FightResult> {
		return api.put<FightResult>('/fight/dialog', {
			dinozId,
			dialogId,
			phaseId,
			autoReequip,
			...(fightProof ? { fightProof } : {})
		});
	}
};
