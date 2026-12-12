BEGIN;

CREATE TABLE public."OfficialFounderSeat" (
  position integer PRIMARY KEY CHECK (position BETWEEN 1 AND 50),
  "receiptId" uuid NOT NULL UNIQUE REFERENCES public."BetaAdmissionReceipt"(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Keep every official position, including receipts with a now-deleted account.
INSERT INTO public."OfficialFounderSeat" (position, "receiptId")
SELECT row_number() OVER (ORDER BY "grantedAt", id)::integer, id
FROM public."BetaAdmissionReceipt" WHERE "campaignId" = 'official-registration' AND "requestId" IS NOT NULL
ORDER BY "grantedAt", id LIMIT 50;
INSERT INTO public."UserRewards" ("rewardId", "userId")
SELECT 1000, r."userId" FROM public."OfficialFounderSeat" s
JOIN public."BetaAdmissionReceipt" r ON r.id = s."receiptId"
WHERE r."userId" IS NOT NULL AND r."userId" = r."accountId"
ON CONFLICT ("rewardId", "userId") DO NOTHING;

CREATE FUNCTION public.dino_founder_after_admission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE next_position integer;
BEGIN
  IF NEW."campaignId" <> 'official-registration' THEN RETURN NEW; END IF;
  PERFORM 1 FROM public."BetaAdmissionCampaign" WHERE id = NEW."campaignId" FOR UPDATE;
  IF NEW."userId" IS NULL OR NEW."userId" <> NEW."accountId" OR NEW."requestId" IS NULL
     OR NOT EXISTS (SELECT 1 FROM public."AccountIdentity" i WHERE i."userId" = NEW."userId" AND i."verifiedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Official founder seats require verified official admission';
  END IF;
  SELECT COALESCE(max(position), 0) + 1 INTO next_position FROM public."OfficialFounderSeat";
  IF next_position <= 50 THEN
    INSERT INTO public."OfficialFounderSeat" (position, "receiptId") VALUES (next_position, NEW.id);
    INSERT INTO public."UserRewards" ("rewardId", "userId") VALUES (1000, NEW."userId")
      ON CONFLICT ("rewardId", "userId") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.dino_founder_after_admission() FROM PUBLIC;
CREATE TRIGGER official_founder_after_admission AFTER INSERT ON public."BetaAdmissionReceipt"
  FOR EACH ROW EXECUTE FUNCTION public.dino_founder_after_admission();
CREATE TRIGGER official_founder_keep_seat BEFORE UPDATE OR DELETE OR TRUNCATE ON public."OfficialFounderSeat"
  FOR EACH STATEMENT EXECUTE FUNCTION public.beta_admission_keep_evidence();

CREATE TABLE public."CompensationEntry" (
  id uuid PRIMARY KEY,
  incident text NOT NULL CHECK (incident ~ '^[A-Z0-9][A-Z0-9_-]{2,63}$'),
  "userId" uuid NOT NULL,
  "evidenceRef" text NOT NULL CHECK (length("evidenceRef") BETWEEN 3 AND 160),
  "policyRef" text NOT NULL CHECK (length("policyRef") BETWEEN 3 AND 160),
  unit text NOT NULL CHECK (unit IN ('GOLD', 'DAILY_TICKET')),
  amount integer NOT NULL CHECK (amount > 0),
  "proposerId" uuid NOT NULL,
  "approverId" uuid,
  "deliveredAt" timestamptz(3),
  UNIQUE (incident, "userId"),
  CHECK (("approverId" IS NULL) = ("deliveredAt" IS NULL)),
  CHECK ("approverId" IS NULL OR "approverId" <> "proposerId")
);
CREATE TRIGGER compensation_keep_record BEFORE DELETE OR TRUNCATE ON public."CompensationEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION public.beta_admission_keep_evidence();

-- The staff service can only credit a recorded, eligible entry and cannot write wallets or inventory directly.
CREATE FUNCTION public.dino_deliver_compensation(entry_id uuid, approver uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE entry public."CompensationEntry";
BEGIN
  SELECT * INTO entry FROM public."CompensationEntry" WHERE id = entry_id FOR UPDATE;
  IF NOT FOUND OR entry."deliveredAt" IS NOT NULL OR entry."proposerId" = approver
     OR NOT EXISTS (SELECT 1 FROM public."StaffIdentity" WHERE id = approver AND role = 'STAFF_OWNER' AND state = 'ACTIVE')
     OR NOT EXISTS (SELECT 1 FROM public."StaffIdentity" WHERE id = entry."proposerId" AND role = 'STAFF_ADMIN' AND state = 'ACTIVE') THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public."User" u WHERE id = entry."userId" AND EXISTS (
    SELECT 1 FROM public."BetaAdmissionReceipt" r WHERE r."campaignId" = 'official-registration' AND r."userId" = u.id
  ) FOR KEY SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF entry.unit = 'GOLD' THEN
    INSERT INTO public."UserWallet" (id, type, amount, "userId") VALUES (pg_catalog.gen_random_uuid(), 'GOLD', entry.amount, entry."userId")
      ON CONFLICT ("userId", type) DO UPDATE SET amount = public."UserWallet".amount + EXCLUDED.amount;
  ELSE
    INSERT INTO public.user_items ("itemId", quantity, "userId") VALUES (997, entry.amount, entry."userId")
      ON CONFLICT ("itemId", "userId") DO UPDATE SET quantity = public.user_items.quantity + EXCLUDED.quantity;
  END IF;
  UPDATE public."CompensationEntry" SET "approverId" = approver, "deliveredAt" = clock_timestamp() WHERE id = entry_id;
  INSERT INTO public."AdminAuditEvent" (id, "actorId", "actorRole", category, capability, event, target, result, after)
  VALUES (pg_catalog.gen_random_uuid(), approver, 'STAFF_OWNER', 'SECURITY', 'OUTAGE_COMPENSATION',
    'COMPENSATION_APPROVED_AND_DELIVERED', entry.id::text, 'APPLIED',
    jsonb_build_object('incident', entry.incident, 'policyRef', entry."policyRef", 'unit', entry.unit, 'amount', entry.amount));
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.dino_deliver_compensation(uuid, uuid) FROM PUBLIC;

CREATE TABLE public."ForumStaffScope" (
  "staffId" uuid NOT NULL REFERENCES public."StaffIdentity"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  category public."ForumCategory" NOT NULL,
  language text NOT NULL CHECK (language IN ('ES', 'FR', 'EN', 'DE')),
  PRIMARY KEY ("staffId", category, language)
);
CREATE TABLE public."ForumRestriction" (
  "userId" uuid PRIMARY KEY REFERENCES public."User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "expiresAt" timestamptz(3) NOT NULL
);
CREATE VIEW public.official_forum_report_review AS
SELECT id, status, "reportedForumTopicId", "reportedForumMessageId" FROM public."Report"
WHERE "reportedForumMessageId" IS NOT NULL WITH LOCAL CHECK OPTION;

COMMIT;
