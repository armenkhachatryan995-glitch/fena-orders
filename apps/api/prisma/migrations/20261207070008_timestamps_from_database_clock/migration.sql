-- ONE CLOCK: Prisma fills @default(now()) on the client (the instance clock) and
-- sends it. dbgenerated("now()") makes Prisma leave these columns out, so
-- Postgres sets them to the now() of the writing transaction.
-- AlterTable
ALTER TABLE "EmailNotification" ALTER COLUMN "createdAt" SET DEFAULT now(),
ALTER COLUMN "lastActivityAt" SET DEFAULT now();

-- AlterTable
ALTER TABLE "Order" ALTER COLUMN "createdAt" SET DEFAULT now();

-- AlterTable
ALTER TABLE "OutboxEvent" ALTER COLUMN "createdAt" SET DEFAULT now();

-- AlterTable
ALTER TABLE "PaymentAttempt" ALTER COLUMN "createdAt" SET DEFAULT now();

-- AlterTable
ALTER TABLE "Refund" ALTER COLUMN "requestedAt" SET DEFAULT now();
