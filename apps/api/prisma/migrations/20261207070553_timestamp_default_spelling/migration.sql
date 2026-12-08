-- Same moment as now(), spelled so that Prisma does not read it back as its own
-- @default(now()) (which it fills in on the client) and plan this change again
-- in every later migration.
-- AlterTable
ALTER TABLE "EmailNotification" ALTER COLUMN "createdAt" SET DEFAULT transaction_timestamp(),
ALTER COLUMN "lastActivityAt" SET DEFAULT transaction_timestamp();

-- AlterTable
ALTER TABLE "Order" ALTER COLUMN "createdAt" SET DEFAULT transaction_timestamp();

-- AlterTable
ALTER TABLE "OutboxEvent" ALTER COLUMN "createdAt" SET DEFAULT transaction_timestamp();

-- AlterTable
ALTER TABLE "PaymentAttempt" ALTER COLUMN "createdAt" SET DEFAULT transaction_timestamp();

-- AlterTable
ALTER TABLE "Refund" ALTER COLUMN "requestedAt" SET DEFAULT transaction_timestamp();
