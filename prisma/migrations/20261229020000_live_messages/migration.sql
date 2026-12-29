ALTER TABLE "Message" ADD COLUMN "clientId" UUID, ADD COLUMN "deliveredAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Message_senderId_clientId_key" ON "Message"("senderId", "clientId");
