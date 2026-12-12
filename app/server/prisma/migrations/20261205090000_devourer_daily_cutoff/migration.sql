-- Ownership evidence starts here. Existing rows establish a baseline only from this installation date.
BEGIN;

CREATE TABLE "devourer_ownership_event" (
    "id" SERIAL PRIMARY KEY,
    "placeId" INTEGER NOT NULL CHECK ("placeId" IN (62, 63, 64)),
    "ownerId" UUID,
    "effectiveAt" TIMESTAMPTZ(6) NOT NULL
);
CREATE INDEX "devourer_ownership_event_placeId_effectiveAt_id_idx"
    ON "devourer_ownership_event" ("placeId", "effectiveAt", "id");

CREATE TABLE "devourer_seed_settlement" (
    "placeId" INTEGER NOT NULL CHECK ("placeId" IN (62, 63, 64)),
    "cutoff" TIMESTAMPTZ(3) NOT NULL CHECK ("cutoff" AT TIME ZONE 'UTC' = date_trunc('day', "cutoff" AT TIME ZONE 'UTC')),
    "ownershipId" INTEGER NOT NULL REFERENCES "devourer_ownership_event" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    "quantity" INTEGER NOT NULL CHECK ("quantity" BETWEEN 0 AND 3),
    PRIMARY KEY ("placeId", "cutoff")
);

CREATE TABLE "devourer_attack_reset" (
    "cutoff" TIMESTAMPTZ(3) PRIMARY KEY
);

CREATE FUNCTION devourer_utc_now() RETURNS TIMESTAMPTZ
LANGUAGE SQL VOLATILE AS $$ SELECT clock_timestamp() $$;

LOCK TABLE "DevourerControl" IN SHARE ROW EXCLUSIVE MODE;
WITH baseline AS (SELECT devourer_utc_now() AS observed_at)
INSERT INTO "devourer_ownership_event" ("placeId", "ownerId", "effectiveAt")
SELECT territory."placeId", control."userId", baseline.observed_at
FROM (VALUES (62), (63), (64)) AS territory("placeId")
CROSS JOIN baseline
LEFT JOIN "DevourerControl" AS control USING ("placeId");

CREATE FUNCTION record_devourer_ownership() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    territory INTEGER;
    owner_id UUID;
    observed_at TIMESTAMPTZ;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."placeId" <> OLD."placeId" THEN
            RAISE EXCEPTION 'Devourer territory identity is immutable';
        END IF;
        IF NEW."userId" = OLD."userId" THEN
            RETURN NEW;
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN
        territory := OLD."placeId";
        owner_id := NULL;
    ELSE
        territory := NEW."placeId";
        owner_id := NEW."userId";
    END IF;
    PERFORM pg_advisory_xact_lock(62064, territory);
    observed_at := devourer_utc_now();
    IF EXISTS (
        SELECT 1 FROM "devourer_ownership_event"
        WHERE "placeId" = territory AND "effectiveAt" > observed_at
    ) OR EXISTS (
        SELECT 1 FROM "devourer_seed_settlement"
        WHERE "placeId" = territory AND "cutoff" > observed_at
    ) THEN
        RAISE EXCEPTION 'Devourer ownership clock moved backwards';
    END IF;
    INSERT INTO "devourer_ownership_event" ("placeId", "ownerId", "effectiveAt")
    VALUES (territory, owner_id, observed_at);
    RETURN NULL;
END $$;

CREATE TRIGGER devourer_ownership_changed
AFTER INSERT OR UPDATE OF "userId", "placeId" OR DELETE ON "DevourerControl"
FOR EACH ROW EXECUTE FUNCTION record_devourer_ownership();

COMMIT;
