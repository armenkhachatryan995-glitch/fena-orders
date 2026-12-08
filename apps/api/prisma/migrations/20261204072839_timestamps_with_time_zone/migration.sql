-- Every timestamp becomes a moment in time (timestamptz) instead of a
-- wall-clock reading. The deadline SQL compares these columns with now() and
-- assigns now() to them; without a zone Postgres converts through the
-- session's TimeZone setting each time, so a database or role not set to UTC
-- would expire orders hours early or late.
--
-- Edited by hand: Prisma generates the type change without USING, which
-- would itself convert the existing values through the TimeZone of whatever
-- session runs the migration. The stored values are UTC (Prisma always
-- writes UTC), so they are read as UTC explicitly.

-- AlterTable
ALTER TABLE "DiscountCoupon" ALTER COLUMN "usedAt" SET DATA TYPE TIMESTAMPTZ(3) USING "usedAt" AT TIME ZONE 'UTC';

-- AlterTable
ALTER TABLE "EmailNotification" ALTER COLUMN "sentAt" SET DATA TYPE TIMESTAMPTZ(3) USING "sentAt" AT TIME ZONE 'UTC';

-- AlterTable
ALTER TABLE "Order" ALTER COLUMN "expiresAt" SET DATA TYPE TIMESTAMPTZ(3) USING "expiresAt" AT TIME ZONE 'UTC',
ALTER COLUMN "paidAt" SET DATA TYPE TIMESTAMPTZ(3) USING "paidAt" AT TIME ZONE 'UTC',
ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMPTZ(3) USING "createdAt" AT TIME ZONE 'UTC',
ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMPTZ(3) USING "updatedAt" AT TIME ZONE 'UTC';

-- AlterTable
ALTER TABLE "OutboxEvent" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMPTZ(3) USING "createdAt" AT TIME ZONE 'UTC',
ALTER COLUMN "publishedAt" SET DATA TYPE TIMESTAMPTZ(3) USING "publishedAt" AT TIME ZONE 'UTC',
ALTER COLUMN "failedAt" SET DATA TYPE TIMESTAMPTZ(3) USING "failedAt" AT TIME ZONE 'UTC';

-- AlterTable
ALTER TABLE "PaymentAttempt" ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMPTZ(3) USING "createdAt" AT TIME ZONE 'UTC';

-- AlterTable
ALTER TABLE "Refund" ALTER COLUMN "requestedAt" SET DATA TYPE TIMESTAMPTZ(3) USING "requestedAt" AT TIME ZONE 'UTC',
ALTER COLUMN "completedAt" SET DATA TYPE TIMESTAMPTZ(3) USING "completedAt" AT TIME ZONE 'UTC';
