-- Dinoz of Clan Championship ranks S, SS and SSS: they wear one of the three palettes of their rank
-- (S: A, B, C; SS: D, E, F; SSS: G, H, I, the 14th character of their look), taken by their id, and,
-- being demons, look like ones (second character 'A', which a reincarnation used to reset).
UPDATE "Dinoz"
SET "display" = overlay("display" placing substr(
        CASE "clanEggRank" WHEN 'S' THEN 'ABC' WHEN 'SS' THEN 'DEF' ELSE 'GHI' END, ("id" % 3) + 1, 1)
    from 14 for 1)
WHERE "clanEggRank" IN ('S', 'SS', 'SSS') AND length("display") >= 14;

UPDATE "Dinoz"
SET "display" = overlay("display" placing 'A' from 2 for 1)
WHERE "clanEggRank" IN ('S', 'SS', 'SSS') AND "raceId" IN (2, 4, 6, 8, 16, 18, 22) AND length("display") >= 2;
