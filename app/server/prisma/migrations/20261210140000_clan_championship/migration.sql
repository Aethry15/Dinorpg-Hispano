-- Clan Championship: editions, registered clans and the pairings of each round.
BEGIN;

CREATE TABLE "ClanChampionship" (
    "id" SERIAL NOT NULL,
    "registrationAt" TIMESTAMPTZ(3) NOT NULL,
    "registrationEndAt" TIMESTAMPTZ(3) NOT NULL,
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "phase" TEXT NOT NULL DEFAULT 'registration',
    "round" INTEGER NOT NULL DEFAULT 0,
    "championClanId" INTEGER,
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClanChampionship_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClanChampionshipEntry" (
    "id" SERIAL NOT NULL,
    "championshipId" INTEGER NOT NULL,
    "clanId" INTEGER NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "draws" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "byes" INTEGER NOT NULL DEFAULT 0,
    "scoreFor" INTEGER NOT NULL DEFAULT 0,
    "scoreAgainst" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClanChampionshipEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClanChampionshipMatch" (
    "id" SERIAL NOT NULL,
    "championshipId" INTEGER NOT NULL,
    "round" INTEGER NOT NULL,
    "slot" INTEGER NOT NULL,
    "leftClanId" INTEGER,
    "rightClanId" INTEGER,
    "battleId" INTEGER,
    "winnerClanId" INTEGER,
    "resolvedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ClanChampionshipMatch_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClanChampionship_startAt_key" ON "ClanChampionship"("startAt");
CREATE UNIQUE INDEX "ClanChampionshipEntry_championshipId_clanId_key" ON "ClanChampionshipEntry"("championshipId", "clanId");
CREATE UNIQUE INDEX "ClanChampionshipMatch_battleId_key" ON "ClanChampionshipMatch"("battleId");
CREATE UNIQUE INDEX "ClanChampionshipMatch_championshipId_round_slot_key" ON "ClanChampionshipMatch"("championshipId", "round", "slot");

ALTER TABLE "ClanChampionshipEntry" ADD CONSTRAINT "ClanChampionshipEntry_championshipId_fkey" FOREIGN KEY ("championshipId") REFERENCES "ClanChampionship"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanChampionshipEntry" ADD CONSTRAINT "ClanChampionshipEntry_clanId_fkey" FOREIGN KEY ("clanId") REFERENCES "Clan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanChampionshipMatch" ADD CONSTRAINT "ClanChampionshipMatch_championshipId_fkey" FOREIGN KEY ("championshipId") REFERENCES "ClanChampionship"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClanChampionshipMatch" ADD CONSTRAINT "ClanChampionshipMatch_battleId_fkey" FOREIGN KEY ("battleId") REFERENCES "ClanBattle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
