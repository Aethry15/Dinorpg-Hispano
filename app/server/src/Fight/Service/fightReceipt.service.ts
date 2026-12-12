import { isPlayableFightReceipt } from '@dinorpg/core/models/fight/fightReceipt.js';
import type { FightResult } from '@dinorpg/core/models/fight/fightResult.js';
import { ExpectedError } from '@dinorpg/core/models/utils/expectedError.js';

/** The caller verifies the account and operation binding before interpreting stored content. */
export function requireStoredFightReceipt(value: unknown): FightResult {
	if (!isPlayableFightReceipt(value)) throw new ExpectedError('fightReceiptReviewRequired', { statusCode: 409 });
	return value;
}
