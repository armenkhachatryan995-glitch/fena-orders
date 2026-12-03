export const COUPON_UNUSABLE_REASONS = ['expired', 'used', 'reserved'] as const;
export type CouponUnusableReason = (typeof COUPON_UNUSABLE_REASONS)[number];

/**
 * Why a coupon cannot be applied to a new order, or null when it can.
 * `reserved` = held by an unpaid order; `used` = that order was paid.
 */
export function couponUnusableReason(coupon: {
  expired: boolean;
  usedAt: Date | null;
  reservedByOrderId: string | null;
}): CouponUnusableReason | null {
  if (coupon.expired) return 'expired';
  if (coupon.usedAt) return 'used';
  if (coupon.reservedByOrderId) return 'reserved';
  return null;
}
