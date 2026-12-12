-- Life points each Dinoz lost in a clan battle fight, shown on the board once the fight is over.
ALTER TABLE "ClanBattleFight" ADD COLUMN "losses" JSONB NOT NULL DEFAULT '[]';
