CREATE TABLE "DojoContribution" (
    "id" BIGSERIAL PRIMARY KEY,
    "tournamentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL CHECK ("amount" > 0),
    "recordedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "DojoContribution_tournamentId_idx" ON "DojoContribution" ("tournamentId");

CREATE TABLE "DojoSettlement" (
    "tournamentId" UUID PRIMARY KEY,
    "base" INTEGER NOT NULL CHECK ("base" >= 0),
    "awards" INTEGER NOT NULL CHECK ("awards" >= 0),
    "systemFunding" INTEGER NOT NULL CHECK ("systemFunding" >= 0),
    "systemUsed" INTEGER NOT NULL CHECK ("systemUsed" BETWEEN 0 AND "systemFunding"),
    "reserve" INTEGER NOT NULL CHECK ("reserve" >= 0),
    "ranking" JSONB NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMPTZ,
    "transferredTo" UUID
);
CREATE INDEX "DojoSettlement_transferredTo_idx" ON "DojoSettlement" ("transferredTo");

CREATE TABLE "DojoQualificationPayment" (
    "tournamentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "score" INTEGER NOT NULL,
    PRIMARY KEY ("tournamentId", "userId")
);

CREATE TABLE "PendingDojoPrize" (
    "tournamentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "stage" TEXT NOT NULL,
    "itemId" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMPTZ,
    PRIMARY KEY ("tournamentId", "userId", "stage", "itemId")
);
CREATE INDEX "PendingDojoPrize_userId_idx" ON "PendingDojoPrize" ("userId");
