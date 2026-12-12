-- Rank of the Clan Championship egg a Dinoz hatched from.
ALTER TABLE "Dinoz" ADD COLUMN "clanEggRank" VARCHAR(3);

-- Once-per-war gains of the egg rank a Dinoz already spent in a war.
ALTER TABLE "ClanBattleDinoz" ADD COLUMN "reviveUsed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "shieldUsed" BOOLEAN NOT NULL DEFAULT false;
