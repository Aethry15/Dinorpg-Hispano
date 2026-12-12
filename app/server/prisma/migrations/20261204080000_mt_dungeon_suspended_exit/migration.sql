-- Historical attempts are deliberately left NULL. Do not backfill provenance.
ALTER TABLE "MtDungeonFightAttempt" ADD COLUMN "atomicPreparationVersion" INTEGER;

CREATE TABLE "MtDungeonSuspendedExit" (
    "runId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "leaderDinozId" INTEGER NOT NULL,
    "mapId" VARCHAR(64) NOT NULL,
    "revision" INTEGER NOT NULL,
    "entrancePlaceId" INTEGER NOT NULL,
    "cancelledAttempt" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MtDungeonSuspendedExit_pkey" PRIMARY KEY ("runId")
);
