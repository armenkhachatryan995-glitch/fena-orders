-- A coupon discounts more than 0% and at most 100%. Prisma cannot express CHECK
-- constraints in schema.prisma, so this one lives only in SQL.
ALTER TABLE "DiscountCoupon"
  ADD CONSTRAINT "DiscountCoupon_discountPercentage_check"
  CHECK ("discountPercentage" > 0 AND "discountPercentage" <= 100);
