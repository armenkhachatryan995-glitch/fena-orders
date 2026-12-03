-- Lines keep the order in which products first appear in the request, so an
-- order shows the same line order as its quote. The unique index replaces the
-- plain index on "orderId" (same leading column).
DROP INDEX "OrderLine_orderId_idx";

ALTER TABLE "OrderLine" ADD COLUMN "position" INTEGER NOT NULL;

CREATE UNIQUE INDEX "OrderLine_orderId_position_key" ON "OrderLine"("orderId", "position");
