CREATE TABLE "AnniversaryCandleGrant" (
    "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "edition" INTEGER NOT NULL,
    "day" INTEGER NOT NULL CHECK ("day" BETWEEN 0 AND 30),
    "quantity" INTEGER NOT NULL CHECK (("day" = 0 AND "quantity" = 5) OR ("day" > 0 AND "quantity" = 1)),
    "delivered" INTEGER NOT NULL DEFAULT 0 CHECK ("delivered" BETWEEN 0 AND "quantity"),
    PRIMARY KEY ("userId", "edition", "day")
);

CREATE TABLE "PendingBoxOpening" (
    "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "boxId" INTEGER NOT NULL CHECK ("boxId" BETWEEN 993 AND 996),
    "itemId" INTEGER,
    "quantity" INTEGER NOT NULL CHECK ("quantity" > 0),
    PRIMARY KEY ("userId", "boxId")
);
