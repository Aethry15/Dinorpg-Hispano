CREATE TABLE "InitialGoldAdjustment" (
    "operation" TEXT NOT NULL,
    "creditedAccounts" INTEGER NOT NULL,
    "creditedGold" BIGINT NOT NULL,
    "appliedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InitialGoldAdjustment_pkey" PRIMARY KEY ("operation")
);
