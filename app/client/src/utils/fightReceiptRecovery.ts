import { isPlayableFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import axios from 'axios';
import type { Router } from 'vue-router';

import { FIGHT_RECEIPT_HASH_PREFIX } from './fightReceiptLocation.js';
import { api } from './http';

export type FightReceiptReference = {
	kind: 'ordinary' | 'guardian' | 'scenario' | 'tower';
	dinozId: number;
	operationId: string;
};

const referencePattern =
	/^(ordinary|guardian|scenario|tower):([1-9]\d{0,9}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function parseFightReceiptReference(value: unknown): FightReceiptReference | null {
	if (typeof value !== 'string') return null;
	const text = value.trim();
	const match = referencePattern.exec(
		text.startsWith(FIGHT_RECEIPT_HASH_PREFIX) ? text.slice(FIGHT_RECEIPT_HASH_PREFIX.length) : text
	);
	if (!match) return null;
	const kind = match[1]!.toLowerCase() as FightReceiptReference['kind'];
	const dinozId = Number(match[2]);
	const operationId = match[3]!.toLowerCase();
	if (dinozId > 2147483647 || ((kind === 'ordinary' || kind === 'tower') && !/^.{14}4.{4}[89ab]/.test(operationId)))
		return null;
	return { kind, dinozId, operationId };
}

export function fightReceiptCode({ kind, dinozId, operationId }: FightReceiptReference): string {
	return `${kind}:${dinozId}:${operationId}`;
}

export function fightReceiptHash(reference: FightReceiptReference): string {
	return FIGHT_RECEIPT_HASH_PREFIX + fightReceiptCode(reference);
}

export async function rememberFightReceipt(router: Router, reference: FightReceiptReference): Promise<boolean> {
	const { path, query, hash } = router.currentRoute.value;
	const nextHash = fightReceiptHash(reference);
	if (hash === nextHash) return true;
	const target = router.resolve({ path, query, hash: nextHash });
	await router.replace({ path, query, hash: nextHash });
	return router.currentRoute.value.fullPath === target.fullPath;
}

export async function readFightReceipt(reference: FightReceiptReference): Promise<FightResult | null> {
	try {
		const value: unknown = await api.post('/fight/receipt', reference);
		return isPlayableFightReceipt(value) ? value : null;
	} catch (error) {
		if (axios.isAxiosError<{ code?: string }>(error) && error.response?.status === 409) {
			const code = error.response.data.code;
			if (code === 'fightOperationUnconfirmed' || code === 'fightReceiptReviewRequired') return null;
		}
		throw error;
	}
}
