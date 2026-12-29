ALTER TYPE "ConfessionStatus" ADD VALUE 'AWAITING_PAYMENT';
CREATE TABLE "Price" ("currency" TEXT NOT NULL PRIMARY KEY, "amount" INTEGER NOT NULL);
-- Amounts are in minor units: kobo and cents.
INSERT INTO "Price" VALUES ('NGN', 100000), ('USD', 200);
CREATE TABLE "Payment" (
  "id" UUID NOT NULL PRIMARY KEY, "confessionId" UUID NOT NULL, "reference" TEXT NOT NULL,
  "currency" TEXT NOT NULL, "amount" INTEGER NOT NULL, "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Payment_confessionId_fkey" FOREIGN KEY ("confessionId") REFERENCES "Confession"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "Payment_reference_key" ON "Payment"("reference");
