-- AlterTable
ALTER TABLE "EmailNotification" ALTER COLUMN "createdAt" SET DEFAULT now(),
ALTER COLUMN "lastActivityAt" SET DEFAULT now();
