import type { DbClient } from '../prisma/db-client';

/**
 * The status changes of a refund, each a single conditional UPDATE: the
 * statement checks the current status and changes it under the row lock it
 * takes, so of any number of simultaneous callers exactly one matches. The
 * others wait for the lock, re-check the WHERE clause against the committed
 * row (READ COMMITTED) and match nothing. Timestamps are the database's
 * (ONE CLOCK, see orders/payment-deadline.ts).
 *
 *   request:   Order  paid           -> refund_pending
 *   complete:  Refund pending        -> completed
 *              Order  refund_pending -> refunded, cancelled
 */

/** Starts the refund of a paid order; null when the order is not `paid` (or does not exist). */
export async function markRefundPendingIfPaid(
  tx: DbClient,
  orderId: string,
): Promise<{ totalMinor: number } | null> {
  const rows = await tx.$queryRaw<{ totalMinor: number }[]>`
    UPDATE "Order"
    SET "paymentStatus" = 'refund_pending', "updatedAt" = now()
    WHERE "id" = ${orderId} AND "paymentStatus" = 'paid'
    RETURNING "totalMinor"`;
  return rows[0] ?? null;
}

/** Completes the pending refund of the order; false when there is none. */
export async function markRefundCompletedIfPending(
  tx: DbClient,
  orderId: string,
): Promise<boolean> {
  const updated = await tx.$executeRaw`
    UPDATE "Refund"
    SET "status" = 'completed', "completedAt" = now()
    WHERE "orderId" = ${orderId} AND "status" = 'pending'`;
  return updated === 1;
}

/** Moves the order from `refund_pending` to refunded and cancelled; false when it was not there. */
export async function markOrderRefunded(tx: DbClient, orderId: string): Promise<boolean> {
  const updated = await tx.$executeRaw`
    UPDATE "Order"
    SET "paymentStatus" = 'refunded', "status" = 'cancelled', "updatedAt" = now()
    WHERE "id" = ${orderId} AND "paymentStatus" = 'refund_pending'`;
  return updated === 1;
}
