export interface BankExchangeRateResponse {
	buyGold: number;
	redeemGold: number;
}

export interface BankConversionResponse {
	wallets: {
		gold: number;
		treasureTicket: number;
	};
}

export interface BankSavingResponse {
	id: string;
	amount: number;
	durationDays: number;
	interestRateBps: number;
	interestRate: number;
	interestGold: number;
	totalGold: number;
	unlockAt: string;
	claimedAt: string | null;
	createdAt: string;
	canClaim: boolean;
}

export interface BankSavingsResponse {
	savings: BankSavingResponse[];
}

export interface ClaimBankSavingResponse {
	saving: BankSavingResponse;
	wallets: {
		gold: number;
	};
}
