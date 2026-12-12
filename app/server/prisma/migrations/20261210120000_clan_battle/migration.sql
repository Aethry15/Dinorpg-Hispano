BEGIN;

-- CreateEnum
CREATE TYPE "ClanBattleSide" AS ENUM ('left', 'right');

-- CreateEnum
CREATE TYPE "ClanBattleDinozState" AS ENUM ('active', 'left', 'dead');

-- CreateTable
CREATE TABLE "ClanBattle" (
    "id" SERIAL NOT NULL,
    "leftClanId" INTEGER NOT NULL,
    "rightClanId" INTEGER NOT NULL,
    "placeId" INTEGER NOT NULL,
    "theme" TEXT NOT NULL,
    "obstacles" JSONB NOT NULL,
    "leftScore" INTEGER NOT NULL DEFAULT 0,
    "rightScore" INTEGER NOT NULL DEFAULT 0,
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "endAt" TIMESTAMPTZ(3) NOT NULL,
    "lastCountAt" TIMESTAMPTZ(3) NOT NULL,
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClanBattle_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClanBattle_clans_check" CHECK ("leftClanId" <> "rightClanId"),
    CONSTRAINT "ClanBattle_dates_check" CHECK ("endAt" > "startAt")
);

-- CreateTable
CREATE TABLE "ClanBattleDinoz" (
    "id" SERIAL NOT NULL,
    "battleId" INTEGER NOT NULL,
    "dinozId" INTEGER NOT NULL,
    "side" "ClanBattleSide" NOT NULL,
    "x" INTEGER NOT NULL,
    "y" INTEGER NOT NULL,
    "moves" INTEGER NOT NULL,
    "movesSince" TIMESTAMPTZ(3) NOT NULL,
    "state" "ClanBattleDinozState" NOT NULL DEFAULT 'active',
    "joinedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClanBattleDinoz_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ClanBattleDinoz_moves_check" CHECK ("moves" >= 0)
);

-- CreateTable
CREATE TABLE "ClanBattleFight" (
    "id" SERIAL NOT NULL,
    "battleId" INTEGER NOT NULL,
    "archiveId" UUID NOT NULL,
    "attackerSide" "ClanBattleSide" NOT NULL,
    "attackerWon" BOOLEAN NOT NULL,
    "x" INTEGER NOT NULL,
    "y" INTEGER NOT NULL,
    "attacker" TEXT NOT NULL,
    "defender" TEXT NOT NULL,
    "fighters" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClanBattleFight_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClanBattleEvent" (
    "id" SERIAL NOT NULL,
    "battleId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClanBattleEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClanBattle_finishedAt_endAt_idx" ON "ClanBattle"("finishedAt", "endAt");
CREATE INDEX "ClanBattle_leftClanId_idx" ON "ClanBattle"("leftClanId");
CREATE INDEX "ClanBattle_rightClanId_idx" ON "ClanBattle"("rightClanId");
CREATE UNIQUE INDEX "ClanBattleDinoz_battleId_dinozId_key" ON "ClanBattleDinoz"("battleId", "dinozId");
CREATE INDEX "ClanBattleDinoz_battleId_state_idx" ON "ClanBattleDinoz"("battleId", "state");
CREATE INDEX "ClanBattleDinoz_dinozId_state_idx" ON "ClanBattleDinoz"("dinozId", "state");
CREATE UNIQUE INDEX "ClanBattleFight_archiveId_key" ON "ClanBattleFight"("archiveId");
CREATE INDEX "ClanBattleFight_battleId_id_idx" ON "ClanBattleFight"("battleId", "id");
CREATE INDEX "ClanBattleEvent_battleId_id_idx" ON "ClanBattleEvent"("battleId", "id");

-- Two Dinoz never stand on the same cell. Prisma cannot describe a partial index.
CREATE UNIQUE INDEX "ClanBattleDinoz_cell_key" ON "ClanBattleDinoz"("battleId", "x", "y") WHERE "state" = 'active';

-- AddForeignKey
ALTER TABLE "ClanBattle" ADD CONSTRAINT "ClanBattle_leftClanId_fkey" FOREIGN KEY ("leftClanId") REFERENCES "Clan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanBattle" ADD CONSTRAINT "ClanBattle_rightClanId_fkey" FOREIGN KEY ("rightClanId") REFERENCES "Clan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanBattleDinoz" ADD CONSTRAINT "ClanBattleDinoz_battleId_fkey" FOREIGN KEY ("battleId") REFERENCES "ClanBattle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanBattleDinoz" ADD CONSTRAINT "ClanBattleDinoz_dinozId_fkey" FOREIGN KEY ("dinozId") REFERENCES "Dinoz"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanBattleFight" ADD CONSTRAINT "ClanBattleFight_battleId_fkey" FOREIGN KEY ("battleId") REFERENCES "ClanBattle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanBattleEvent" ADD CONSTRAINT "ClanBattleEvent_battleId_fkey" FOREIGN KEY ("battleId") REFERENCES "ClanBattle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;