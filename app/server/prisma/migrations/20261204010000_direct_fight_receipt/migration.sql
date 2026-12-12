CREATE TABLE "DirectFightReceipt" (
    "operationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "dinozId" INTEGER NOT NULL,
    "autoReequip" BOOLEAN NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DirectFightReceipt_pkey" PRIMARY KEY ("operationId")
);
