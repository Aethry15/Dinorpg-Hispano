BEGIN;

-- CreateEnum
CREATE TYPE "StaffRole" AS ENUM ('STAFF_OWNER', 'STAFF_ADMIN', 'STAFF_MODERATOR', 'STAFF_OPERATOR');

-- CreateEnum
CREATE TYPE "StaffIdentityState" AS ENUM ('ENROLLMENT', 'ACTIVE', 'RECOVERY', 'DISABLED');

-- CreateEnum
CREATE TYPE "StaffFactorState" AS ENUM ('PENDING', 'ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "StaffChallengePurpose" AS ENUM ('ENROLLMENT', 'RECOVERY', 'REAUTH');

-- CreateEnum
CREATE TYPE "StaffAuditCategory" AS ENUM ('SECURITY', 'SUPPORT', 'GOLD', 'ITEMS', 'DINOZ', 'PROGRESS');

-- CreateEnum
CREATE TYPE "StaffOperationState" AS ENUM ('PROPOSED', 'APPROVED', 'APPLIED', 'REJECTED');

-- CreateTable
CREATE TABLE "StaffIdentity" (
    "id" UUID NOT NULL,
    "login" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "StaffRole" NOT NULL,
    "state" "StaffIdentityState" NOT NULL DEFAULT 'ENROLLMENT',
    "generation" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabledAt" TIMESTAMPTZ(3),

    CONSTRAINT "StaffIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffPermissionScope" (
    "staffId" UUID NOT NULL,
    "capability" TEXT NOT NULL,
    "scopeKind" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,

    CONSTRAINT "StaffPermissionScope_pkey" PRIMARY KEY ("staffId","capability","scopeKind","scopeKey")
);

-- CreateTable
CREATE TABLE "StaffTotpFactor" (
    "id" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "state" "StaffFactorState" NOT NULL DEFAULT 'PENDING',
    "formatVersion" INTEGER NOT NULL DEFAULT 1,
    "algorithm" TEXT NOT NULL DEFAULT 'SHA1',
    "digits" INTEGER NOT NULL DEFAULT 6,
    "periodSeconds" INTEGER NOT NULL DEFAULT 30,
    "keyVersion" TEXT,
    "wrappedKey" BYTEA,
    "nonce" BYTEA,
    "ciphertext" BYTEA,
    "tag" BYTEA,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "confirmedAt" TIMESTAMPTZ(3),
    "endedAt" TIMESTAMPTZ(3),
    "lastAcceptedStep" BIGINT,

    CONSTRAINT "StaffTotpFactor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffSession" (
    "tokenHash" VARCHAR(64) NOT NULL,
    "staffId" UUID NOT NULL,
    "factorId" UUID NOT NULL,
    "generation" BIGINT NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "idleExpiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StaffSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateTable
CREATE TABLE "StaffChallenge" (
    "id" UUID NOT NULL,
    "tokenHash" VARCHAR(64) NOT NULL,
    "staffId" UUID NOT NULL,
    "factorId" UUID,
    "sessionHash" VARCHAR(64),
    "operationId" UUID,
    "action" TEXT,
    "resource" TEXT,
    "requestHash" VARCHAR(64),
    "purpose" "StaffChallengePurpose" NOT NULL,
    "generation" BIGINT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "verifiedAt" TIMESTAMPTZ(3),
    "consumedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StaffChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffRecoveryCode" (
    "id" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "factorId" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "digest" VARCHAR(64) NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StaffRecoveryCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffAttemptWindow" (
    "subject" VARCHAR(64) NOT NULL,
    "purpose" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "failuresAt" TIMESTAMPTZ(3)[],

    CONSTRAINT "StaffAttemptWindow_pkey" PRIMARY KEY ("subject","purpose","kind")
);

-- CreateTable
CREATE TABLE "SupportCase" (
    "id" UUID NOT NULL,
    "openedById" UUID NOT NULL,
    "assignedToId" UUID,
    "appealOfId" UUID,
    "subjectRef" TEXT,
    "evidenceRef" TEXT,
    "severity" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SupportCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminOperation" (
    "id" UUID NOT NULL,
    "caseId" UUID NOT NULL,
    "proposerId" UUID NOT NULL,
    "approverId" UUID,
    "executorId" UUID,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "authorizationRef" TEXT,
    "receiptRef" TEXT,
    "state" "StaffOperationState" NOT NULL DEFAULT 'PROPOSED',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AdminOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdminAuditEvent" (
    "id" UUID NOT NULL,
    "actorId" UUID NOT NULL,
    "actorRole" "StaffRole" NOT NULL,
    "capability" TEXT,
    "category" "StaffAuditCategory" NOT NULL,
    "event" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "caseId" UUID,
    "operationId" UUID,
    "authorizationRef" TEXT,
    "reason" TEXT,
    "result" TEXT NOT NULL,
    "receiptRef" TEXT,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffIdentity_login_key" ON "StaffIdentity"("login");

-- CreateIndex
CREATE INDEX "StaffTotpFactor_staffId_state_idx" ON "StaffTotpFactor"("staffId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "StaffTotpFactor_id_staffId_key" ON "StaffTotpFactor"("id", "staffId");

-- CreateIndex
CREATE INDEX "StaffSession_staffId_revokedAt_idx" ON "StaffSession"("staffId", "revokedAt");

-- CreateIndex
CREATE INDEX "StaffSession_expiresAt_idx" ON "StaffSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "StaffSession_tokenHash_staffId_key" ON "StaffSession"("tokenHash", "staffId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffChallenge_tokenHash_key" ON "StaffChallenge"("tokenHash");

-- CreateIndex
CREATE INDEX "StaffChallenge_staffId_purpose_expiresAt_idx" ON "StaffChallenge"("staffId", "purpose", "expiresAt");

-- CreateIndex
CREATE INDEX "StaffRecoveryCode_staffId_batchId_idx" ON "StaffRecoveryCode"("staffId", "batchId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffRecoveryCode_factorId_digest_key" ON "StaffRecoveryCode"("factorId", "digest");

-- CreateIndex
CREATE INDEX "SupportCase_assignedToId_state_idx" ON "SupportCase"("assignedToId", "state");

-- CreateIndex
CREATE INDEX "AdminOperation_caseId_state_idx" ON "AdminOperation"("caseId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "AdminOperation_proposerId_action_idempotencyKey_key" ON "AdminOperation"("proposerId", "action", "idempotencyKey");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_actorId_createdAt_idx" ON "AdminAuditEvent"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "AdminAuditEvent_caseId_createdAt_idx" ON "AdminAuditEvent"("caseId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AdminAuditEvent_operationId_event_key" ON "AdminAuditEvent"("operationId", "event");

-- AddForeignKey
ALTER TABLE "StaffPermissionScope" ADD CONSTRAINT "StaffPermissionScope_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffTotpFactor" ADD CONSTRAINT "StaffTotpFactor_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSession" ADD CONSTRAINT "StaffSession_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSession" ADD CONSTRAINT "StaffSession_factorId_staffId_fkey" FOREIGN KEY ("factorId", "staffId") REFERENCES "StaffTotpFactor"("id", "staffId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffChallenge" ADD CONSTRAINT "StaffChallenge_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffChallenge" ADD CONSTRAINT "StaffChallenge_factorId_staffId_fkey" FOREIGN KEY ("factorId", "staffId") REFERENCES "StaffTotpFactor"("id", "staffId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffChallenge" ADD CONSTRAINT "StaffChallenge_sessionHash_staffId_fkey" FOREIGN KEY ("sessionHash", "staffId") REFERENCES "StaffSession"("tokenHash", "staffId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffChallenge" ADD CONSTRAINT "StaffChallenge_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "AdminOperation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffRecoveryCode" ADD CONSTRAINT "StaffRecoveryCode_factorId_staffId_fkey" FOREIGN KEY ("factorId", "staffId") REFERENCES "StaffTotpFactor"("id", "staffId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCase" ADD CONSTRAINT "SupportCase_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCase" ADD CONSTRAINT "SupportCase_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCase" ADD CONSTRAINT "SupportCase_appealOfId_fkey" FOREIGN KEY ("appealOfId") REFERENCES "SupportCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminOperation" ADD CONSTRAINT "AdminOperation_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminOperation" ADD CONSTRAINT "AdminOperation_proposerId_fkey" FOREIGN KEY ("proposerId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminOperation" ADD CONSTRAINT "AdminOperation_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminOperation" ADD CONSTRAINT "AdminOperation_executorId_fkey" FOREIGN KEY ("executorId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminAuditEvent" ADD CONSTRAINT "AdminAuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "StaffIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminAuditEvent" ADD CONSTRAINT "AdminAuditEvent_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "SupportCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminAuditEvent" ADD CONSTRAINT "AdminAuditEvent_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "AdminOperation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "StaffIdentity_single_owner"
ON "StaffIdentity" ("role") WHERE "role" = 'STAFF_OWNER' AND "state" <> 'DISABLED';

CREATE UNIQUE INDEX "StaffTotpFactor_single_active"
ON "StaffTotpFactor" ("staffId") WHERE "state" = 'ACTIVE';

CREATE UNIQUE INDEX "StaffTotpFactor_single_pending"
ON "StaffTotpFactor" ("staffId") WHERE "state" = 'PENDING';

ALTER TABLE "StaffIdentity" ADD CHECK (
    "generation" >= 0 AND "login" = lower(btrim("login"))
    AND (("state" = 'DISABLED') = ("disabledAt" IS NOT NULL))
);

ALTER TABLE "StaffPermissionScope" ADD CHECK (
    "capability" <> '' AND "scopeKind" <> '' AND "scopeKey" <> ''
);

ALTER TABLE "StaffTotpFactor" ADD CHECK (
    "formatVersion" = 1 AND "algorithm" = 'SHA1' AND "digits" = 6 AND "periodSeconds" = 30
    AND "createdAt" < "expiresAt"
    AND ("lastAcceptedStep" IS NULL OR "lastAcceptedStep" >= 0)
    AND ("confirmedAt" IS NULL OR ("confirmedAt" >= "createdAt" AND "confirmedAt" < "expiresAt"))
    AND ("endedAt" IS NULL OR "endedAt" >= COALESCE("confirmedAt", "createdAt"))
    AND ("state" <> 'ACTIVE' OR ("confirmedAt" IS NOT NULL AND "lastAcceptedStep" IS NOT NULL))
    AND ("state" <> 'PENDING' OR "confirmedAt" IS NULL)
    AND (("state" IN ('EXPIRED', 'REVOKED')) = ("endedAt" IS NOT NULL))
    AND (
      ("state" IN ('PENDING', 'ACTIVE') AND "keyVersion" IS NOT NULL AND "wrappedKey" IS NOT NULL
        AND "nonce" IS NOT NULL AND "ciphertext" IS NOT NULL AND "tag" IS NOT NULL
        AND length("wrappedKey") = 40 AND length("nonce") = 12 AND length("tag") = 16 AND length("ciphertext") = 20)
      OR
      ("state" IN ('EXPIRED', 'REVOKED') AND "keyVersion" IS NULL AND "wrappedKey" IS NULL
        AND "nonce" IS NULL AND "ciphertext" IS NULL AND "tag" IS NULL)
    )
);

ALTER TABLE "StaffSession" ADD CHECK (
    "tokenHash" ~ '^[0-9a-f]{64}$' AND "generation" >= 0
    AND "issuedAt" <= "lastSeenAt" AND "lastSeenAt" < "idleExpiresAt" AND "idleExpiresAt" <= "expiresAt"
    AND ("revokedAt" IS NULL OR "revokedAt" >= "issuedAt")
);

ALTER TABLE "StaffChallenge" ADD CHECK (
    "tokenHash" ~ '^[0-9a-f]{64}$' AND "generation" >= 0 AND "createdAt" < "expiresAt"
    AND ("verifiedAt" IS NULL OR ("verifiedAt" >= "createdAt" AND "verifiedAt" < "expiresAt"))
    AND ("consumedAt" IS NULL OR ("verifiedAt" IS NOT NULL AND "consumedAt" >= "verifiedAt" AND "consumedAt" < "expiresAt"))
    AND ("revokedAt" IS NULL OR ("revokedAt" >= "createdAt" AND "consumedAt" IS NULL))
    AND (
      ("purpose" = 'REAUTH' AND "factorId" IS NOT NULL AND "sessionHash" IS NOT NULL AND "operationId" IS NOT NULL
        AND "action" IS NOT NULL AND "resource" IS NOT NULL AND "requestHash" IS NOT NULL AND "requestHash" ~ '^[0-9a-f]{64}$')
      OR
      ("purpose" <> 'REAUTH' AND "sessionHash" IS NULL AND "operationId" IS NULL
        AND "action" IS NULL AND "resource" IS NULL AND "requestHash" IS NULL)
    )
);

ALTER TABLE "StaffRecoveryCode" ADD CHECK (
    "digest" ~ '^[0-9a-f]{64}$'
    AND ("usedAt" IS NULL OR "usedAt" >= "issuedAt")
    AND ("revokedAt" IS NULL OR ("revokedAt" >= "issuedAt" AND "usedAt" IS NULL))
);

ALTER TABLE "StaffAttemptWindow" ADD CHECK (
    "subject" ~ '^[0-9a-f]{64}$'
    AND "purpose" IN ('login', 'enrollment', 'recovery', 'reauth')
    AND cardinality("failuresAt") <= CASE
        WHEN "kind" = 'identity' THEN 5 WHEN "kind" = 'origin' THEN 30 ELSE -1 END
);

ALTER TABLE "SupportCase" ADD CHECK ("revision" >= 0 AND "id" IS DISTINCT FROM "appealOfId");

ALTER TABLE "AdminOperation" ADD CHECK (
    "requestHash" ~ '^[0-9a-f]{64}$' AND length(btrim("idempotencyKey")) > 0
    AND ("approverId" IS NULL OR "approverId" IS DISTINCT FROM "proposerId")
    AND ("executorId" IS NULL OR "executorId" IS DISTINCT FROM "approverId")
    AND ("state" NOT IN ('APPROVED', 'APPLIED') OR ("approverId" IS NOT NULL AND "authorizationRef" IS NOT NULL))
    AND ("state" <> 'APPLIED' OR ("executorId" IS NOT NULL AND "receiptRef" IS NOT NULL))
);

ALTER TABLE "AdminAuditEvent" ADD CHECK (
    "category" NOT IN ('GOLD', 'ITEMS', 'DINOZ', 'PROGRESS')
    OR ("caseId" IS NOT NULL AND "operationId" IS NOT NULL AND "authorizationRef" IS NOT NULL
        AND "reason" IS NOT NULL AND "receiptRef" IS NOT NULL AND "before" IS NOT NULL AND "after" IS NOT NULL)
);

CREATE FUNCTION staff_advance_generation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."generation" < OLD."generation" THEN
        RAISE EXCEPTION 'Staff generation cannot go backwards';
    END IF;
    IF NEW."generation" = OLD."generation" AND
       (OLD."role" IS DISTINCT FROM NEW."role" OR OLD."passwordHash" IS DISTINCT FROM NEW."passwordHash"
        OR OLD."state" IS DISTINCT FROM NEW."state") THEN
        NEW."generation" := OLD."generation" + 1;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "StaffIdentity_advance_generation"
BEFORE UPDATE ON "StaffIdentity" FOR EACH ROW EXECUTE FUNCTION staff_advance_generation();

CREATE FUNCTION staff_scope_advance_generation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW."staffId" IS DISTINCT FROM OLD."staffId" THEN
        RAISE EXCEPTION 'Staff scope cannot change its holder';
    END IF;
    IF TG_OP = 'DELETE' THEN
        UPDATE public."StaffIdentity" SET "generation" = "generation" + 1 WHERE "id" = OLD."staffId";
        RETURN OLD;
    END IF;
    UPDATE public."StaffIdentity" SET "generation" = "generation" + 1 WHERE "id" = NEW."staffId";
    RETURN NEW;
END;
$$;

CREATE TRIGGER "StaffPermissionScope_advance_generation"
AFTER INSERT OR UPDATE OR DELETE ON "StaffPermissionScope" FOR EACH ROW
EXECUTE FUNCTION staff_scope_advance_generation();

CREATE FUNCTION staff_totp_monotone() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."lastAcceptedStep" IS NOT NULL AND
       (NEW."lastAcceptedStep" IS NULL OR NEW."lastAcceptedStep" < OLD."lastAcceptedStep") THEN
        RAISE EXCEPTION 'TOTP step cannot go backwards';
    END IF;
    IF OLD."state" IN ('REVOKED', 'EXPIRED') AND NEW."state" IS DISTINCT FROM OLD."state" THEN
        RAISE EXCEPTION 'Inactive TOTP factor cannot be reactivated';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "StaffTotpFactor_monotone"
BEFORE UPDATE ON "StaffTotpFactor" FOR EACH ROW EXECUTE FUNCTION staff_totp_monotone();

CREATE FUNCTION staff_audit_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Administrative audit is append-only';
END;
$$;

CREATE TRIGGER "AdminAuditEvent_append_only"
BEFORE UPDATE OR DELETE OR TRUNCATE ON "AdminAuditEvent"
FOR EACH STATEMENT EXECUTE FUNCTION staff_audit_append_only();

REVOKE ALL ON TABLE "AdminAuditEvent" FROM PUBLIC;

COMMIT;
