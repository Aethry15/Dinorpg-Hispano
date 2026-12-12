CREATE TABLE "ChristmasDailyTicketGrant" (
    "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
    "day" DATE NOT NULL,
    PRIMARY KEY ("userId", "day")
);
