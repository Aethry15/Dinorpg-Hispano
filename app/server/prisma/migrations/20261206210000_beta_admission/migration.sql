BEGIN;

-- CreateTable
CREATE TABLE "BetaAdmissionDocumentSet" (
    "id" UUID NOT NULL,
    "termsVersion" TEXT NOT NULL,
    "privacyVersion" TEXT NOT NULL,
    "betaVersion" TEXT NOT NULL,
    "materials" JSONB NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "publishedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BetaAdmissionDocumentSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BetaAdmissionCampaign" (
    "id" TEXT NOT NULL,
    "open" BOOLEAN NOT NULL DEFAULT false,
    "capacity" INTEGER,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "documentSetId" UUID,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BetaAdmissionCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BetaAdmissionRequest" (
    "id" UUID NOT NULL,
    "campaignId" TEXT NOT NULL,
    "documentSetId" UUID NOT NULL,
    "epoch" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "identityHash" VARCHAR(64) NOT NULL,
    "originHash" VARCHAR(64) NOT NULL,
    "handleHash" VARCHAR(64) NOT NULL,
    "credentialHash" VARCHAR(64) NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "acceptedAt" TIMESTAMPTZ(3) NOT NULL,
    "language" TEXT NOT NULL,
    "gameRulesVersion" TEXT NOT NULL,
    "reissuedAt" TIMESTAMPTZ(3)[],

    CONSTRAINT "BetaAdmissionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BetaAdmissionReceipt" (
    "id" UUID NOT NULL,
    "campaignId" TEXT NOT NULL,
    "requestId" UUID,
    "accountId" UUID NOT NULL,
    "userId" UUID,
    "documentSetId" UUID,
    "acceptedAt" TIMESTAMPTZ(3),
    "language" TEXT,
    "grantedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BetaAdmissionReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BetaAdmissionDocumentSet_sha256_key" ON "BetaAdmissionDocumentSet"("sha256");

-- CreateIndex
CREATE UNIQUE INDEX "BetaAdmissionRequest_handleHash_key" ON "BetaAdmissionRequest"("handleHash");

-- CreateIndex
CREATE UNIQUE INDEX "BetaAdmissionRequest_credentialHash_key" ON "BetaAdmissionRequest"("credentialHash");

-- CreateIndex
CREATE INDEX "BetaAdmissionRequest_campaignId_issuedAt_idx" ON "BetaAdmissionRequest"("campaignId", "issuedAt");

-- CreateIndex
CREATE INDEX "BetaAdmissionRequest_campaignId_identityHash_issuedAt_idx" ON "BetaAdmissionRequest"("campaignId", "identityHash", "issuedAt");

-- CreateIndex
CREATE INDEX "BetaAdmissionRequest_campaignId_originHash_issuedAt_idx" ON "BetaAdmissionRequest"("campaignId", "originHash", "issuedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BetaAdmissionReceipt_requestId_key" ON "BetaAdmissionReceipt"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "BetaAdmissionReceipt_campaignId_accountId_key" ON "BetaAdmissionReceipt"("campaignId", "accountId");

-- AddForeignKey
ALTER TABLE "BetaAdmissionCampaign" ADD CONSTRAINT "BetaAdmissionCampaign_documentSetId_fkey" FOREIGN KEY ("documentSetId") REFERENCES "BetaAdmissionDocumentSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaAdmissionRequest" ADD CONSTRAINT "BetaAdmissionRequest_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "BetaAdmissionCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaAdmissionRequest" ADD CONSTRAINT "BetaAdmissionRequest_documentSetId_fkey" FOREIGN KEY ("documentSetId") REFERENCES "BetaAdmissionDocumentSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaAdmissionReceipt" ADD CONSTRAINT "BetaAdmissionReceipt_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "BetaAdmissionCampaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaAdmissionReceipt" ADD CONSTRAINT "BetaAdmissionReceipt_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "BetaAdmissionRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaAdmissionReceipt" ADD CONSTRAINT "BetaAdmissionReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BetaAdmissionReceipt" ADD CONSTRAINT "BetaAdmissionReceipt_documentSetId_fkey" FOREIGN KEY ("documentSetId") REFERENCES "BetaAdmissionDocumentSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "BetaAdmissionDocumentSet" ADD CHECK (
    "sha256" ~ '^[0-9a-f]{64}$' AND btrim("termsVersion") <> '' AND btrim("privacyVersion") <> ''
    AND btrim("betaVersion") <> '' AND jsonb_typeof("materials") = 'object'
    AND "materials" ?& ARRAY['ES','FR','EN','DE']
);

ALTER TABLE "BetaAdmissionCampaign" ADD CHECK (
    "revision" >= 0 AND "epoch" >= 0 AND ("capacity" IS NULL OR "capacity" BETWEEN 1 AND 15)
    AND (NOT "open" OR ("capacity" IS NOT NULL AND "documentSetId" IS NOT NULL))
);

ALTER TABLE "BetaAdmissionRequest" ADD CHECK (
    "epoch" >= 0 AND "handleHash" ~ '^[0-9a-f]{64}$' AND "credentialHash" ~ '^[0-9a-f]{64}$'
    AND "identityHash" ~ '^[0-9a-f]{64}$' AND "originHash" ~ '^[0-9a-f]{64}$'
    AND "acceptedAt" = "issuedAt" AND "expiresAt" = "issuedAt" + interval '24 hours'
    AND "language" IN ('ES','FR','EN','DE') AND "reissuedAt" IS NOT NULL
    AND (("consumedAt" IS NULL) = ("passwordHash" IS NOT NULL))
    AND ("consumedAt" IS NULL OR ("consumedAt" >= "issuedAt" AND "consumedAt" < "expiresAt"))
);

ALTER TABLE "BetaAdmissionReceipt" ADD CHECK (
    ("userId" IS NULL OR "userId" = "accountId")
    AND (
      ("requestId" IS NULL AND "documentSetId" IS NULL AND "acceptedAt" IS NULL AND "language" IS NULL)
      OR
      ("requestId" IS NOT NULL AND "documentSetId" IS NOT NULL AND "acceptedAt" IS NOT NULL
        AND "language" IS NOT NULL AND "language" IN ('ES','FR','EN','DE') AND "acceptedAt" <= "grantedAt")
    )
);

CREATE FUNCTION beta_admission_keep_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Beta admission evidence cannot be removed or replaced';
END;
$$;

CREATE TRIGGER "BetaAdmissionDocumentSet_immutable"
BEFORE UPDATE OR DELETE OR TRUNCATE ON "BetaAdmissionDocumentSet"
FOR EACH STATEMENT EXECUTE FUNCTION beta_admission_keep_evidence();

CREATE TRIGGER "BetaAdmissionReceipt_keep_seat"
BEFORE DELETE OR TRUNCATE ON "BetaAdmissionReceipt"
FOR EACH STATEMENT EXECUTE FUNCTION beta_admission_keep_evidence();

CREATE FUNCTION beta_admission_preserve_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."userId" IS NOT NULL OR
       (to_jsonb(NEW) - 'userId') IS DISTINCT FROM (to_jsonb(OLD) - 'userId') THEN
        RAISE EXCEPTION 'Beta admission receipt is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "BetaAdmissionReceipt_preserve"
BEFORE UPDATE ON "BetaAdmissionReceipt" FOR EACH ROW EXECUTE FUNCTION beta_admission_preserve_receipt();

REVOKE ALL ON TABLE "BetaAdmissionRequest", "BetaAdmissionReceipt" FROM PUBLIC;

COMMIT;
