-- DropIndex
DROP INDEX "Order_customerId_createdAt_idx";

-- DropIndex
DROP INDEX "OutboxEvent_publishedAt_failedAt_createdAt_idx";

-- CreateIndex
CREATE INDEX "EmailNotification_createdAt_id_idx" ON "EmailNotification"("createdAt", "id");

-- CreateIndex
CREATE INDEX "Order_customerId_createdAt_id_idx" ON "Order"("customerId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "OutboxEvent_createdAt_id_idx" ON "OutboxEvent"("createdAt", "id");

-- Raw SQL only: Prisma 6 cannot describe a partial index (see the comment on
-- OutboxEvent in schema.prisma). Later migrations created with `migrate dev`
-- plan a DROP INDEX for these two; delete that statement from them.

-- The relay: oldest waiting rows first. With `IS NULL` predicates the old
-- composite index could not give `createdAt` order, so every tick sorted the
-- whole backlog. This index holds only waiting rows, already in that order.
CREATE INDEX "OutboxEvent_waiting_createdAt_idx" ON "OutboxEvent" ("createdAt")
  WHERE "publishedAt" IS NULL AND "failedAt" IS NULL;

-- The dead-letter count of the System page: a handful of rows, not a scan.
CREATE INDEX "OutboxEvent_dead_letter_idx" ON "OutboxEvent" ("failedAt")
  WHERE "failedAt" IS NOT NULL;
