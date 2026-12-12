CREATE TABLE "AccountIdentity" (
    "userId" UUID PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "epoch" BIGINT NOT NULL DEFAULT 0 CHECK ("epoch" >= 0),
    "verifiedEmail" TEXT,
    "verifiedAt" TIMESTAMPTZ(3),
    CHECK (("verifiedEmail" IS NULL) = ("verifiedAt" IS NULL))
);

CREATE TABLE "AccountSession" (
    "tokenHash" VARCHAR(64) PRIMARY KEY CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
    "userId" UUID NOT NULL REFERENCES "AccountIdentity"("userId") ON DELETE CASCADE ON UPDATE CASCADE,
    "epoch" BIGINT NOT NULL CHECK ("epoch" >= 0),
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL,
    "absoluteExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "idleExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    CHECK ("issuedAt" <= "lastSeenAt" AND "lastSeenAt" < "idleExpiresAt" AND "idleExpiresAt" <= "absoluteExpiresAt"),
    CHECK ("revokedAt" IS NULL OR "revokedAt" >= "issuedAt")
);

CREATE INDEX "AccountSession_userId_idx" ON "AccountSession"("userId");
CREATE INDEX "AccountSession_absoluteExpiresAt_idx" ON "AccountSession"("absoluteExpiresAt");

CREATE TYPE "AccountCredentialPurpose" AS ENUM ('VERIFY_EMAIL', 'RECOVER_ACCESS');

CREATE TABLE "AccountCredential" (
    "tokenHash" VARCHAR(64) PRIMARY KEY CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
    "userId" UUID NOT NULL REFERENCES "AccountIdentity"("userId") ON DELETE CASCADE ON UPDATE CASCADE,
    "purpose" "AccountCredentialPurpose" NOT NULL,
    "destination" TEXT NOT NULL,
    "epoch" BIGINT NOT NULL CHECK ("epoch" >= 0),
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL CHECK ("expiresAt" > "issuedAt"),
    "consumedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    CHECK ("consumedAt" IS NULL OR ("consumedAt" >= "issuedAt" AND "consumedAt" < "expiresAt")),
    CHECK ("revokedAt" IS NULL OR "revokedAt" >= "issuedAt"),
    CHECK ("consumedAt" IS NULL OR "revokedAt" IS NULL)
);

CREATE INDEX "AccountCredential_userId_purpose_idx" ON "AccountCredential"("userId", "purpose");
CREATE INDEX "AccountCredential_expiresAt_idx" ON "AccountCredential"("expiresAt");

-- Account state writers share the User row lock. This also covers the
-- existing administrative writers, without changing their authorization.
CREATE FUNCTION invalidate_account_identity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public."AccountIdentity" SET "epoch" = "epoch" + 1 WHERE "userId" = NEW."id";
    RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_account_identity
AFTER UPDATE OF "password", "role", "bannedUntil" ON "User"
FOR EACH ROW
WHEN (OLD."password" IS DISTINCT FROM NEW."password"
   OR OLD."role" IS DISTINCT FROM NEW."role"
   OR OLD."bannedUntil" IS DISTINCT FROM NEW."bannedUntil")
EXECUTE FUNCTION invalidate_account_identity();
