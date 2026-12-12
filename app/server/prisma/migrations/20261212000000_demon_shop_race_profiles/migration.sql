CREATE TABLE "DemonShopProfile" (
    "raceId" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "price" INTEGER NOT NULL CHECK ("price" > 0),
    "fire" INTEGER NOT NULL CHECK ("fire" >= 0),
    "wood" INTEGER NOT NULL CHECK ("wood" >= 0),
    "water" INTEGER NOT NULL CHECK ("water" >= 0),
    "lightning" INTEGER NOT NULL CHECK ("lightning" >= 0),
    "air" INTEGER NOT NULL CHECK ("air" >= 0),
    "racialSkillIds" INTEGER[] NOT NULL CHECK (cardinality("racialSkillIds") > 0),
    "skillRolls" JSONB NOT NULL CHECK (jsonb_typeof("skillRolls") = 'array'),
    CONSTRAINT "DemonShopProfile_pkey" PRIMARY KEY ("raceId")
);

INSERT INTO "DemonShopProfile" (
    "raceId", "enabled", "price", "fire", "wood", "water", "lightning", "air", "racialSkillIds", "skillRolls"
) VALUES
    (2, false, 600, 6, 2, 1, 1, 1, ARRAY[61114],
        '[{"element":1,"tier":1,"count":3,"openBranches":true},{"element":2,"tier":1,"count":2},{"element":3,"tier":1,"count":1},{"element":4,"tier":1,"count":1},{"element":5,"tier":1,"count":1}]'),
    (4, true, 800, 7, 1, 2, 1, 0, ARRAY[61103, 61115],
        '[{"element":1,"tier":1,"count":3,"openBranches":true},{"element":1,"tier":2,"count":1},{"element":2,"tier":1,"count":1},{"element":3,"tier":1,"count":2},{"element":4,"tier":1,"count":1}]'),
    (6, true, 700, 0, 1, 5, 4, 1, ARRAY[61118, 61102],
        '[{"element":2,"tier":1,"count":1},{"element":3,"tier":1,"count":3,"openBranches":true},{"element":4,"tier":1,"count":3},{"element":5,"tier":1,"count":1}]'),
    (8, false, 700, 1, 0, 1, 7, 2, ARRAY[61116],
        '[{"element":1,"tier":1,"count":1},{"element":3,"tier":1,"count":1},{"element":4,"tier":1,"count":3,"openBranches":true},{"element":4,"tier":2,"count":1},{"element":5,"tier":1,"count":2}]'),
    (16, true, 700, 1, 8, 1, 1, 0, ARRAY[61111],
        '[{"element":1,"tier":1,"count":1},{"element":2,"tier":1,"count":3,"openBranches":true},{"element":2,"tier":2,"count":2},{"element":3,"tier":1,"count":1},{"element":4,"tier":1,"count":1}]'),
    (18, true, 900, 1, 3, 1, 5, 1, ARRAY[61101],
        '[{"element":1,"tier":1,"count":1},{"element":2,"tier":1,"count":2},{"element":3,"tier":1,"count":1},{"element":4,"tier":1,"count":3,"openBranches":true},{"element":5,"tier":1,"count":1}]'),
    (22, false, 800, 2, 0, 4, 1, 6, ARRAY[61112],
        '[{"element":1,"tier":1,"count":2},{"element":3,"tier":1,"count":3},{"element":4,"tier":1,"count":1},{"element":5,"tier":1,"count":3}]');
