export const BANK_BUY_GOLD = 1200;
export const BANK_REDEEM_GOLD = 1000;
export const BANK_EXCHANGE_RATE_JOB_KEY = 'bank-refresh-treasure-ticket-rate';

const BANK_SAVING_RATE_SCALE = 10000;

export function getBankSavingInterestRateFromBps(interestRateBps: number) {
	return interestRateBps / BANK_SAVING_RATE_SCALE;
}

export function getBankSavingInterestGold(amount: number, interestRateBps: number) {
	return Math.round((amount * interestRateBps) / BANK_SAVING_RATE_SCALE);
}

export function getBankSavingTotalGold(amount: number, interestRateBps: number) {
	return amount + getBankSavingInterestGold(amount, interestRateBps);
}
