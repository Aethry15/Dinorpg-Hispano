-- Keep uncertain combat evidence after releasing a live expedition.
CREATE TABLE "MtDungeonFightRecovery" (
    "runId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "leaderDinozId" INTEGER NOT NULL,
    "dungeonId" VARCHAR(64) NOT NULL,
    "attemptId" UUID NOT NULL,
    "tokens" UUID[] NOT NULL,
    "operatorId" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "evidence" JSONB NOT NULL,
    "releasedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MtDungeonFightRecovery_pkey" PRIMARY KEY ("runId")
);

CREATE INDEX "MtDungeonFightRecovery_userId_dungeonId_idx" ON "MtDungeonFightRecovery"("userId", "dungeonId");
