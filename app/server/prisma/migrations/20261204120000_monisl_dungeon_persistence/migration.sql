-- Island-only ledgers. No backfill or alteration of existing reserves and expeditions.
BEGIN;

CREATE TABLE "MonislDungeonGoldReserve" (
    "userId" UUID NOT NULL,
    "dungeonId" VARCHAR(64) NOT NULL,
    "totalGold" INTEGER NOT NULL,
    "algorithmVersion" INTEGER NOT NULL,
    "definitionHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MonislDungeonGoldReserve_pkey" PRIMARY KEY ("userId", "dungeonId"),
    CONSTRAINT "MonislDungeonGoldReserve_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MonislDungeonGoldReserve_totalGold_check" CHECK (
        ("dungeonId" = 'mbegin' AND "totalGold" BETWEEN 40000 AND 60000)
        OR ("dungeonId" = 'mquetz' AND "totalGold" BETWEEN 110000 AND 180000)
        OR ("dungeonId" = 'mcuzco' AND "totalGold" BETWEEN 350000 AND 560000)
    ),
    CONSTRAINT "MonislDungeonGoldReserve_algorithmVersion_check" CHECK ("algorithmVersion" > 0),
    CONSTRAINT "MonislDungeonGoldReserve_definitionHash_check" CHECK ("definitionHash" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE "MonislDungeonGoldDeposit" (
    "userId" UUID NOT NULL,
    "dungeonId" VARCHAR(64) NOT NULL,
    "mapId" VARCHAR(64) NOT NULL,
    "level" INTEGER NOT NULL,
    "x" INTEGER NOT NULL,
    "y" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "claimedAt" TIMESTAMPTZ(3),
    CONSTRAINT "MonislDungeonGoldDeposit_pkey" PRIMARY KEY ("userId", "dungeonId", "mapId", "level", "x", "y"),
    CONSTRAINT "MonislDungeonGoldDeposit_userId_dungeonId_fkey" FOREIGN KEY ("userId", "dungeonId") REFERENCES "MonislDungeonGoldReserve"("userId", "dungeonId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MonislDungeonGoldDeposit_mapId_check" CHECK ("mapId" ~ ('^' || "dungeonId" || '_(0|[1-9][0-9]*)$')),
    CONSTRAINT "MonislDungeonGoldDeposit_tile_check" CHECK ("level" >= 0 AND "x" >= 0 AND "y" >= 0),
    CONSTRAINT "MonislDungeonGoldDeposit_amount_check" CHECK ("amount" >= 0)
);

CREATE TABLE "MonislDungeonChestClaim" (
    "userId" UUID NOT NULL,
    "dungeonId" VARCHAR(64) NOT NULL,
    "mapId" VARCHAR(64) NOT NULL,
    "scenarioIndex" INTEGER NOT NULL,
    "claimedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MonislDungeonChestClaim_pkey" PRIMARY KEY ("userId", "dungeonId", "mapId", "scenarioIndex"),
    CONSTRAINT "MonislDungeonChestClaim_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MonislDungeonChestClaim_dungeonId_check" CHECK ("dungeonId" IN ('mbegin', 'mquetz', 'mcuzco')),
    CONSTRAINT "MonislDungeonChestClaim_mapId_check" CHECK ("mapId" ~ ('^' || "dungeonId" || '_(0|[1-9][0-9]*)$')),
    CONSTRAINT "MonislDungeonChestClaim_scenarioIndex_check" CHECK ("scenarioIndex" >= 0)
);

CREATE TABLE "MonislDungeonCompletion" (
    "userId" UUID NOT NULL,
    "dungeonId" VARCHAR(64) NOT NULL,
    "finalMapId" VARCHAR(64) NOT NULL,
    "completedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MonislDungeonCompletion_pkey" PRIMARY KEY ("userId", "dungeonId"),
    CONSTRAINT "MonislDungeonCompletion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MonislDungeonCompletion_dungeonId_check" CHECK ("dungeonId" IN ('mbegin', 'mquetz', 'mcuzco')),
    CONSTRAINT "MonislDungeonCompletion_finalMapId_check" CHECK ("finalMapId" ~ ('^' || "dungeonId" || '_(0|[1-9][0-9]*)$'))
);

COMMIT;
