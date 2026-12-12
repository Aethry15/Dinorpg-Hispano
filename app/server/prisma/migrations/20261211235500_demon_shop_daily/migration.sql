CREATE TABLE "DemonShopOffer" (
    "id" SERIAL NOT NULL,
    "userId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "slot" SMALLINT NOT NULL,
    "raceId" INTEGER NOT NULL,
    "display" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "invokedDinozId" INTEGER,
    CONSTRAINT "DemonShopOffer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DemonShopOffer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DemonShopOffer_slot_check" CHECK ("slot" BETWEEN 0 AND 5),
    CONSTRAINT "DemonShopOffer_price_check" CHECK ("price" > 0)
);

CREATE UNIQUE INDEX "DemonShopOffer_userId_day_slot_key" ON "DemonShopOffer"("userId", "day", "slot");
