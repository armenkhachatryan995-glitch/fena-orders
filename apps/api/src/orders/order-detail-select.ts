import type { Prisma } from '@prisma/client';

/**
 * Latest payment attempts shown on an order. More than an order can have
 * (MAX_FAILED_PAYMENT_ATTEMPTS failed and one success), so the list is
 * complete and `OrderDto` counts the failed attempts from it.
 */
export const MAX_PAYMENT_ATTEMPTS_SHOWN = 20;

/** The columns a `PaymentAttemptDto` is built from. */
export const PAYMENT_ATTEMPT_SELECT = {
  id: true,
  outcome: true,
  failureReason: true,
  createdAt: true,
} satisfies Prisma.PaymentAttemptSelect;

/** The columns an `OrderDto` is built from. Nothing else is read. */
export const ORDER_DETAIL_SELECT = {
  id: true,
  createdAt: true,
  status: true,
  paymentStatus: true,
  currency: true,
  deliveryCountry: true,
  vatRateBps: true,
  couponCode: true,
  couponPercentage: true,
  couponCategory: true,
  subtotalMinor: true,
  discountMinor: true,
  vatMinor: true,
  totalMinor: true,
  expiresAt: true,
  paidAt: true,
  customer: { select: { name: true } },
  lines: {
    orderBy: { position: 'asc' },
    select: {
      productId: true,
      productName: true,
      category: true,
      unitPriceMinor: true,
      quantity: true,
      subtotalMinor: true,
      discountMinor: true,
      netMinor: true,
      vatMinor: true,
      totalMinor: true,
    },
  },
  paymentAttempts: {
    orderBy: { createdAt: 'desc' },
    take: MAX_PAYMENT_ATTEMPTS_SHOWN,
    select: PAYMENT_ATTEMPT_SELECT,
  },
  refund: { select: { status: true, amountMinor: true, requestedAt: true, completedAt: true } },
  emails: {
    orderBy: { type: 'asc' },
    select: { type: true, status: true, attempts: true, sentAt: true },
  },
} satisfies Prisma.OrderSelect;

export type OrderDetailRow = Prisma.OrderGetPayload<{ select: typeof ORDER_DETAIL_SELECT }>;
