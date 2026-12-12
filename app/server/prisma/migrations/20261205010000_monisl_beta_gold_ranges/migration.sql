BEGIN;

-- Enforce the known definitions on new writes. Do not rewrite or reject existing
-- incompatible rows at deployment: keep them available for integrity review.
ALTER TABLE "MonislDungeonGoldReserve"
    ADD CONSTRAINT "MonislDungeonGoldReserve_betaTotalGold_check" CHECK (
        "algorithmVersion" = 1 AND (
            ("dungeonId" = 'mbegin' AND "totalGold" BETWEEN 40000 AND 60000
                AND "definitionHash" = '3689e5617b4e95ae76f1fa85d86eee09eb375351ba6049f33256487e46fb28de')
            OR ("dungeonId" = 'mquetz' AND "totalGold" BETWEEN 110000 AND 180000
                AND "definitionHash" = '24b9c7d46312f5c8df4b12491e31fa5b3a3e57922968bae75cdc8d518f1476fa')
            OR ("dungeonId" = 'mcuzco' AND "totalGold" BETWEEN 350000 AND 560000
                AND "definitionHash" = '2ca52df7a74f5df44cd2529d60dd77a6d1cc1782fa2b663aaff3c795ac06ba09')
            OR ("dungeonId" = 'mbegin' AND "totalGold" BETWEEN 20000 AND 30000
                AND "definitionHash" = 'a050b7dfea0731cf0f0d0dc701b338db2ff40d4d83c9a6a4c7270ca33e2b0f10')
            OR ("dungeonId" = 'mquetz' AND "totalGold" BETWEEN 50000 AND 70000
                AND "definitionHash" = 'c523693d7360acf3978349585b2022b2cdba2be2c0b3442f95830e1247a2b78e')
            OR ("dungeonId" = 'mcuzco' AND "totalGold" BETWEEN 280000 AND 320000
                AND "definitionHash" = '4767233581c4f58c2aeef8afa27377d913585947329786c019f7dd88216bdf1c')
        )
    ) NOT VALID;

ALTER TABLE "MonislDungeonGoldReserve" DROP CONSTRAINT "MonislDungeonGoldReserve_totalGold_check";
ALTER TABLE "MonislDungeonGoldReserve"
    RENAME CONSTRAINT "MonislDungeonGoldReserve_betaTotalGold_check" TO "MonislDungeonGoldReserve_totalGold_check";

COMMIT;
