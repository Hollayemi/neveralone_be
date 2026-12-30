CREATE TYPE "RefundStatus" AS ENUM ('NONE', 'NEEDED', 'REQUESTED', 'REFUNDED', 'FAILED');
CREATE TYPE "DayStatus" AS ENUM ('CLEAN', 'TEMPTED', 'RELAPSED');
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "GroupKind" AS ENUM ('PRAYER', 'DEVOTION', 'DISCUSSION');
CREATE TYPE "HelpKind" AS ENUM ('TALK', 'PRAY');
CREATE TYPE "HelpStatus" AS ENUM ('WAITING', 'ACTIVE', 'CLOSED');
ALTER TYPE "AssignmentStatus" ADD VALUE 'EXPIRED';

ALTER TABLE "User"
  ADD COLUMN "adultConfirmedAt" TIMESTAMP(3),
  ADD COLUMN "consentAt" TIMESTAMP(3),
  ADD COLUMN "consentVersion" TEXT,
  ADD COLUMN "alias" TEXT,
  ADD COLUMN "isSafeguarding" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'Africa/Lagos',
  ADD COLUMN "reminderHour" INTEGER,
  ADD COLUMN "lastRemindedOn" TEXT,
  ADD COLUMN "notifyMessages" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "notifyReminders" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "notifyCommunity" BOOLEAN NOT NULL DEFAULT true;
CREATE UNIQUE INDEX "User_alias_key" ON "User"("alias");

ALTER TABLE "Consultant"
  ADD COLUMN "replyHours" INTEGER NOT NULL DEFAULT 12,
  ADD COLUMN "conductAcceptedAt" TIMESTAMP(3),
  ADD COLUMN "notifyEmail" TEXT,
  ADD COLUMN "notifyPhone" TEXT,
  ADD COLUMN "emailAlerts" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "smsAlerts" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "onCall" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "shifts" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

ALTER TABLE "Confession"
  ADD COLUMN "coveredUntil" TIMESTAMP(3),
  ADD COLUMN "expiryNoticeAt" TIMESTAMP(3),
  ADD COLUMN "stuckNoticeAt" TIMESTAMP(3);
ALTER TABLE "Plan" ADD COLUMN "remindedAt" TIMESTAMP(3);

ALTER TABLE "Report"
  ALTER COLUMN "assignmentId" DROP NOT NULL,
  ADD COLUMN "groupMessageId" UUID,
  ADD COLUMN "helpId" UUID,
  ADD COLUMN "resolvedAt" TIMESTAMP(3),
  ADD COLUMN "resolvedById" UUID,
  ADD COLUMN "resolution" TEXT;

ALTER TABLE "Payment"
  ADD COLUMN "refundStatus" "RefundStatus" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "refundReason" TEXT,
  ADD COLUMN "refundedAt" TIMESTAMP(3),
  ALTER COLUMN "confessionId" DROP NOT NULL,
  DROP CONSTRAINT "Payment_confessionId_fkey",
  ADD CONSTRAINT "Payment_confessionId_fkey" FOREIGN KEY ("confessionId") REFERENCES "Confession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Payment_confessionId_idx" ON "Payment"("confessionId");
-- Cases that were already paid for get two months from the day of payment.
UPDATE "Confession" c SET "coveredUntil" = p."paidAt" + INTERVAL '2 months'
  FROM (SELECT "confessionId", MAX("paidAt") AS "paidAt" FROM "Payment" WHERE "paidAt" IS NOT NULL GROUP BY "confessionId") p
  WHERE c."id" = p."confessionId" AND c."status" = 'ASSIGNED';

CREATE TABLE "Donation" (
  "id" UUID NOT NULL PRIMARY KEY, "reference" TEXT NOT NULL, "currency" TEXT NOT NULL, "amount" INTEGER NOT NULL,
  "paidAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Donation_reference_key" ON "Donation"("reference");

CREATE TABLE "SiteSetting" ("key" TEXT NOT NULL PRIMARY KEY, "value" TEXT NOT NULL);

CREATE TABLE "Journey" (
  "id" UUID NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "title" TEXT NOT NULL, "shareWithConsultant" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "Journey_userId_idx" ON "Journey"("userId");

CREATE TABLE "JourneyDay" (
  "journeyId" UUID NOT NULL REFERENCES "Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "day" TEXT NOT NULL, "status" "DayStatus" NOT NULL, "note" TEXT, "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("journeyId", "day")
);

CREATE TABLE "Reflection" (
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "weekStart" TEXT NOT NULL, "hard" TEXT NOT NULL, "helped" TEXT NOT NULL, "goal" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("userId", "weekStart")
);

CREATE TABLE "Celebration" (
  "id" UUID NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "days" INTEGER NOT NULL, "streakKey" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Celebration_streakKey_days_key" ON "Celebration"("streakKey", "days");
CREATE INDEX "Celebration_createdAt_idx" ON "Celebration"("createdAt");

CREATE TABLE "Cheer" (
  "celebrationId" UUID NOT NULL REFERENCES "Celebration"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  PRIMARY KEY ("celebrationId", "userId")
);

CREATE TABLE "Testimony" (
  "id" UUID NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "body" TEXT NOT NULL, "rating" INTEGER, "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "Amen" (
  "testimonyId" UUID NOT NULL REFERENCES "Testimony"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  PRIMARY KEY ("testimonyId", "userId")
);

CREATE TABLE "Group" (
  "id" UUID NOT NULL PRIMARY KEY, "name" TEXT NOT NULL, "description" TEXT NOT NULL, "kind" "GroupKind" NOT NULL,
  "pinned" TEXT, "createdById" UUID NOT NULL, "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "Group_name_key" ON "Group"("name");

CREATE TABLE "GroupMember" (
  "groupId" UUID NOT NULL REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "moderator" BOOLEAN NOT NULL DEFAULT false, "removedAt" TIMESTAMP(3),
  "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("groupId", "userId")
);

CREATE TABLE "GroupMessage" (
  "id" UUID NOT NULL PRIMARY KEY,
  "groupId" UUID NOT NULL REFERENCES "Group"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "senderId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "body" TEXT, "audio" BYTEA, "audioType" TEXT, "audioSeconds" INTEGER, "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "GroupMessage_groupId_createdAt_idx" ON "GroupMessage"("groupId", "createdAt");

CREATE TABLE "HelpRequest" (
  "id" UUID NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "kind" "HelpKind" NOT NULL, "status" "HelpStatus" NOT NULL DEFAULT 'WAITING',
  "consultantId" UUID REFERENCES "Consultant"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "acceptedAt" TIMESTAMP(3), "closedAt" TIMESTAMP(3), "escalatedAt" TIMESTAMP(3)
);
CREATE INDEX "HelpRequest_status_idx" ON "HelpRequest"("status");
-- One open request per person.
CREATE UNIQUE INDEX "HelpRequest_one_open" ON "HelpRequest"("userId") WHERE "status" IN ('WAITING', 'ACTIVE');

CREATE TABLE "HelpMessage" (
  "id" UUID NOT NULL PRIMARY KEY,
  "helpId" UUID NOT NULL REFERENCES "HelpRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "senderId" UUID NOT NULL, "body" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "HelpMessage_helpId_createdAt_idx" ON "HelpMessage"("helpId", "createdAt");

CREATE TABLE "PushSubscription" (
  "endpoint" TEXT NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "p256dh" TEXT NOT NULL, "auth" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PushSubscription_userId_idx" ON "PushSubscription"("userId");

CREATE TABLE "Notification" (
  "id" UUID NOT NULL PRIMARY KEY,
  "userId" UUID NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "title" TEXT NOT NULL, "url" TEXT NOT NULL, "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
