import { MAX_FAILED_PAYMENT_ATTEMPTS, type PaymentStatus } from '@fena/shared';

export const ORDER_ACTIONS = ['pay', 'refund'] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

interface PaymentState {
  paymentStatus: PaymentStatus;
  expiresAt: Date;
  /** Failed payment attempts so far; 0 when left out. */
  failedPaymentAttempts?: number;
}

/**
 * Whether the order can still be paid. `expiresAt` is the source of truth: a
 * pending order past it is not payable even if the expiry job has not run yet.
 * Nor is one that used up its failed attempts (MAX_FAILED_PAYMENT_ATTEMPTS).
 */
export function isPayable(order: PaymentState, now: Date): boolean {
  return (
    order.paymentStatus === 'pending' &&
    now < order.expiresAt &&
    (order.failedPaymentAttempts ?? 0) < MAX_FAILED_PAYMENT_ATTEMPTS
  );
}

/** What the customer may do with the order right now. Clients show only these. */
export function availableActions(order: PaymentState, now: Date): OrderAction[] {
  if (isPayable(order, now)) return ['pay'];
  if (order.paymentStatus === 'paid') return ['refund'];
  return [];
}

/** Whole seconds left to pay, rounded up; 0 when the order is not payable. */
export function secondsUntilExpiry(order: PaymentState, now: Date): number {
  if (!isPayable(order, now)) return 0;
  return Math.ceil((order.expiresAt.getTime() - now.getTime()) / 1000);
}
