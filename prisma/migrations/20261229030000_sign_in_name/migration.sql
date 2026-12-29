ALTER TABLE "User" ADD COLUMN "loginName" TEXT;
CREATE UNIQUE INDEX "User_loginName_key" ON "User"("loginName");
CREATE UNIQUE INDEX "User_recoveryHash_key" ON "User"("recoveryHash");
