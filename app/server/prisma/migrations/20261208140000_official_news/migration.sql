BEGIN;

CREATE TABLE public."OfficialNews" (
    "newsId" integer PRIMARY KEY REFERENCES public.news(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    category text NOT NULL CHECK (category IN ('announcement', 'update', 'maintenance', 'event', 'compensation', 'notice')),
    revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
-- Only this restricted view can be used to remove an editorial scope.
CREATE VIEW public.official_news_editor AS
SELECT "staffId", capability, "scopeKind", "scopeKey" FROM public."StaffPermissionScope"
WHERE capability = 'NEWS_PUBLISH' AND "scopeKind" = 'OFFICIAL_NEWS' AND "scopeKey" = 'production'
WITH LOCAL CHECK OPTION;

REVOKE ALL ON public."OfficialNews", public.official_news_editor FROM PUBLIC;

-- The player service still creates legacy rows for game jobs. It cannot edit official copy or schedules.
CREATE FUNCTION public.dino_news_protect_editorial() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE previous_id integer; next_id integer;
BEGIN
    IF current_user = 'prod_app' THEN
        IF TG_TABLE_NAME = 'news' THEN
            previous_id := OLD.id;
        ELSE
            IF TG_OP <> 'INSERT' THEN previous_id := OLD."newsId"; END IF;
            IF TG_OP <> 'DELETE' THEN next_id := NEW."newsId"; END IF;
        END IF;
        IF EXISTS (SELECT 1 FROM public."OfficialNews" WHERE "newsId" IN (previous_id, next_id)) THEN
            RAISE EXCEPTION 'Official news requires the editorial service' USING ERRCODE = '42501';
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER official_news_keep_editorial BEFORE UPDATE OR DELETE ON public.news
    FOR EACH ROW EXECUTE FUNCTION public.dino_news_protect_editorial();
CREATE TRIGGER official_news_keep_translations BEFORE INSERT OR UPDATE OR DELETE ON public.news_translations
    FOR EACH ROW EXECUTE FUNCTION public.dino_news_protect_editorial();
CREATE TRIGGER official_news_keep_poll BEFORE INSERT OR UPDATE OR DELETE ON public.polls
    FOR EACH ROW EXECUTE FUNCTION public.dino_news_protect_editorial();
COMMIT;
