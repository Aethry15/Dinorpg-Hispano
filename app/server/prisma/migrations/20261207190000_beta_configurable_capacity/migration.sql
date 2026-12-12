BEGIN;

ALTER TABLE "BetaAdmissionCampaign"
    DROP CONSTRAINT "BetaAdmissionCampaign_check",
    ADD CONSTRAINT "BetaAdmissionCampaign_valid_configuration" CHECK (
        "revision" >= 0 AND "epoch" >= 0 AND ("capacity" IS NULL OR "capacity" >= 1)
        AND (NOT "open" OR ("capacity" IS NOT NULL AND "documentSetId" IS NOT NULL))
    );

COMMIT;
