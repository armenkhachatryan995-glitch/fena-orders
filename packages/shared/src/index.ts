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
  'PRICE_CHANGED',
  'ORDER_NOT_FOUND',
  'ORDER_EXPIRED',
  'ORDER_NOT_PAYABLE',
  'ORDER_NOT_REFUNDABLE',
  'TOO_MANY_PAYMENT_ATTEMPTS',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_KEY_REUSED',
  'VALIDATION_FAILED',
  // System demo tools only.
  'FAILED_EMAIL_NOT_FOUND',
  'EMAIL_RETRY_NOT_NEEDED',
  // Emitted by the exception filter for framework and unexpected errors.
  'BAD_REQUEST',
  'NOT_FOUND',
  'PAYLOAD_TOO_LARGE',
  'SERVICE_BUSY',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Failed payment attempts after which an order cannot be paid any more, like
 * a card's attempt limit: it bounds the attempts stored per order and stops
 * an order being used to try card after card. The order then expires as usual.
 */
export const MAX_FAILED_PAYMENT_ATTEMPTS = 10;

/** Most products in one order, after entries for the same product are merged. */
export const MAX_ORDER_ITEMS = 50;
/** Largest quantity of one product in one order. */
export const MAX_ITEM_QUANTITY = 999;

/** Why a coupon of the customer cannot be applied: `reserved` by an unpaid order, `used` by a paid one. */
export const COUPON_UNUSABLE_REASONS = ['expired', 'used', 'reserved'] as const;
export type CouponUnusableReason = (typeof COUPON_UNUSABLE_REASONS)[number];

/** Why a product cannot be ordered by this customer right now. */
export const PRODUCT_NOT_ORDERABLE_REASONS = [
  'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
  'OUT_OF_STOCK',
] as const;
export type ProductNotOrderableReason = (typeof PRODUCT_NOT_ORDERABLE_REASONS)[number];

export * from './api-contract';
