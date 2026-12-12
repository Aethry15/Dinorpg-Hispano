-- Preserve committed dungeon combat results independently of the live run.
CREATE TABLE "MtDungeonFightReceipt" (
    "attemptId" UUID NOT NULL,
    "token" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "leaderDinozId" INTEGER NOT NULL,
    "runId" UUID NOT NULL,
    "scenarioIndex" INTEGER NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MtDungeonFightReceipt_pkey" PRIMARY KEY ("attemptId")
);

CREATE UNIQUE INDEX "MtDungeonFightReceipt_token_key" ON "MtDungeonFightReceipt"("token");
