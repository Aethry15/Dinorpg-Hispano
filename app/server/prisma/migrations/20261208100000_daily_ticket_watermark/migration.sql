BEGIN;

CREATE TABLE public."DailyTicketGrant" (
    "userId" UUID PRIMARY KEY REFERENCES public."User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
    "lastDay" DATE NOT NULL
);

-- Preserve delivery on the cutover day for existing accounts with a recorded login.
-- A new account created after this migration has no watermark until its first official claim.
INSERT INTO public."DailyTicketGrant" ("userId", "lastDay")
SELECT id, ("lastLogin" AT TIME ZONE 'UTC')::date FROM public."User";

COMMIT;
