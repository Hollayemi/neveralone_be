-- AlterTable
ALTER TABLE "HelpMessage" ADD COLUMN     "audio" BYTEA,
ADD COLUMN     "audioSeconds" INTEGER,
ADD COLUMN     "audioType" TEXT,
ALTER COLUMN "body" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Report" ADD COLUMN     "commentId" UUID;

-- CreateTable
CREATE TABLE "CelebrationComment" (
    "id" UUID NOT NULL,
    "celebrationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CelebrationComment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CelebrationComment_celebrationId_createdAt_idx" ON "CelebrationComment"("celebrationId", "createdAt");

-- AddForeignKey
ALTER TABLE "CelebrationComment" ADD CONSTRAINT "CelebrationComment_celebrationId_fkey" FOREIGN KEY ("celebrationId") REFERENCES "Celebration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CelebrationComment" ADD CONSTRAINT "CelebrationComment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
