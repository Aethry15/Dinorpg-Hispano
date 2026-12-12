-- One-time reward of an account for completing an NPC's whole mission list.
BEGIN;

CREATE TABLE "UserNpcMissionReward" (
    "id" SERIAL NOT NULL,
    "userId" UUID NOT NULL,
    "group" VARCHAR(32) NOT NULL,
    "claimedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserNpcMissionReward_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "UserNpcMissionReward_userId_group_key" ON "UserNpcMissionReward"("userId", "group");

ALTER TABLE "UserNpcMissionReward" ADD CONSTRAINT "UserNpcMissionReward_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
