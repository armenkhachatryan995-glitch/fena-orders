export const COUNTRIES = ['GB', 'IE'] as const;
export type Country = (typeof COUNTRIES)[number];
export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];
export const CATEGORIES = ['furniture', 'electronics'] as const;
/** A product or coupon category; null = no category (for a coupon: every product). */
export type Category = (typeof CATEGORIES)[number] | null;

/** VAT rate per delivery country, in basis points (2000 = 20%). */
export const VAT_RATE_BPS: Record<Country, number> = { GB: 2000, IE: 2300 };

export const ORDER_STATUSES = ['open', 'confirmed', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const PAYMENT_STATUSES = [
  'pending',
  'paid',
  'expired',
  'refund_pending',
  'refunded',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const ERROR_CODES = [
  'CUSTOMER_NOT_FOUND',
  'PRODUCT_NOT_FOUND',
  'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
  'OUT_OF_STOCK',
  'COUPON_NOT_FOUND',
  'COUPON_EXPIRED',
  'COUPON_ALREADY_USED',
  'COUPON_NOT_ELIGIBLE',
  'ORDER_NOT_FOUND',
  'ORDER_EXPIRED',
  'ORDER_NOT_PAYABLE',
  'ORDER_NOT_REFUNDABLE',
  // System demo tools only.
  'FAILED_EMAIL_NOT_FOUND',
  'EMAIL_RETRY_NOT_NEEDED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'VALIDATION_FAILED',
  // Emitted by the exception filter for framework and unexpected errors.
  'NOT_FOUND',
  'SERVICE_BUSY',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
