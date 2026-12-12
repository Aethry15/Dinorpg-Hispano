CREATE TABLE "PepperMissionReceipt" (
    "operationId" UUID PRIMARY KEY,
    "userId" UUID NOT NULL,
    "dinozId" INTEGER NOT NULL,
    "missionId" INTEGER NOT NULL,
    "missionKey" TEXT NOT NULL,
    "progression" INTEGER NOT NULL,
    "action" TEXT NOT NULL CHECK ("action" IN ('fight', 'manual')),
    "autoReequip" BOOLEAN NOT NULL DEFAULT false,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PepperMissionReceipt_dinozId_idx" ON "PepperMissionReceipt" ("dinozId");
