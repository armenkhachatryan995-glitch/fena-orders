-- AlterTable
ALTER TABLE "EmailNotification" ADD COLUMN     "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "lastActivityAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill. A notification is created by the payment, so the order's "paidAt"
-- is when it was created; its last activity is the send, where there was one.
-- Giving old rows their real age (and not the time of this migration) also
-- means that the sweep does not suddenly send emails that have been waiting
-- for longer than the give-up age.
UPDATE "EmailNotification" AS n
SET "createdAt" = o."paidAt",
    "lastActivityAt" = COALESCE(n."sentAt", o."paidAt")
FROM "Order" AS o
WHERE o."id" = n."orderId" AND o."paidAt" IS NOT NULL;

-- CreateIndex
CREATE INDEX "EmailNotification_status_lastActivityAt_idx" ON "EmailNotification"("status", "lastActivityAt");
