-- MIG-103: retain confirmed payments after their live entities are removed.
BEGIN;

ALTER TABLE public.tournament_reward_payment
    DROP CONSTRAINT "tournament_reward_payment_tournamentId_fkey",
    DROP CONSTRAINT "tournament_reward_payment_userId_fkey";

CREATE FUNCTION public.preserve_tournament_reward_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Tournament reward receipt is immutable';
END;
$$;

CREATE TRIGGER tournament_reward_receipt_immutable
BEFORE UPDATE OR DELETE OR TRUNCATE ON public.tournament_reward_payment
FOR EACH STATEMENT EXECUTE FUNCTION public.preserve_tournament_reward_receipt();

REVOKE ALL ON TABLE public.tournament_reward_payment FROM PUBLIC;

COMMIT;
