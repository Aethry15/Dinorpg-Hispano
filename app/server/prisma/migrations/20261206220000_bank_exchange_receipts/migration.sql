-- MIG-102: durable Bank R6 exchanges, independent of account reset or deletion.
BEGIN;

CREATE TABLE "BankExchangeReceipt" (
    "accountId" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "policyVersion" TEXT NOT NULL DEFAULT 'R6',
    "weekStartUtc" TIMESTAMPTZ(3),
    "confirmedAt" TIMESTAMPTZ(3) NOT NULL,
    "unitGold" INTEGER NOT NULL,
    "goldDelta" INTEGER NOT NULL,
    "ticketDelta" INTEGER NOT NULL,
    CONSTRAINT "BankExchangeReceipt_pkey" PRIMARY KEY ("accountId", "operationId"),
    CONSTRAINT "BankExchangeReceipt_terms" CHECK (
        "quantity" > 0 AND "policyVersion" = 'R6' AND (
            ("direction" = 'BUY' AND "quantity" <= 50
             AND "weekStartUtc" IS NOT NULL
             AND "weekStartUtc" = (date_trunc('week', "confirmedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
             AND "unitGold" = 1200 AND "goldDelta"::bigint = -1200::bigint * "quantity"
             AND "ticketDelta" = "quantity")
         OR ("direction" = 'REDEEM' AND "weekStartUtc" IS NULL
             AND "unitGold" = 1000 AND "goldDelta"::bigint = 1000::bigint * "quantity"
             AND "ticketDelta" = -"quantity")
        )
    )
);

CREATE INDEX "BankExchangeReceipt_accountId_weekStartUtc_idx"
    ON "BankExchangeReceipt"("accountId", "weekStartUtc");

CREATE FUNCTION bank_exchange_preserve_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Bank exchange receipt is immutable';
END;
$$;

CREATE TRIGGER "BankExchangeReceipt_immutable"
BEFORE UPDATE OR DELETE OR TRUNCATE ON "BankExchangeReceipt"
FOR EACH STATEMENT EXECUTE FUNCTION bank_exchange_preserve_receipt();

REVOKE ALL ON TABLE "BankExchangeReceipt" FROM PUBLIC;

COMMIT;
