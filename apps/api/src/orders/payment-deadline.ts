import type { PaymentStatus } from '@fena/shared';
import type { DbClient } from '../prisma/db-client';

/**
 * ONE CLOCK. Whether an unpaid order can still be paid or must expire is
 * decided by the database clock (`now()`), never by the clock of an API or
 * worker instance: instances can disagree about the time, but they share one
 * database. The two transitions out of `pending` are mirror conditions on the
 * same row, so exactly one of them can match:
 *
 *   pay:    "paymentStatus" = 'pending' AND "expiresAt" >  now()
 *   expire: "paymentStatus" = 'pending' AND "expiresAt" <= now()
 *
 * Each is a single UPDATE that checks and changes the row under its row lock;
 * the loser waits, re-checks `paymentStatus` and matches nothing. `now()` is
 * the start time of the transaction, so every statement of one transaction
 * sees the same moment.
 *
 * Everything derived from the deadline uses the same clock through
 * `databaseNow`: the `secondsUntilExpiry` and `availableActions` of an order
 * response, and the delay of the expiry job. An instance whose own clock is
 * wrong therefore still tells the client what the database will decide.
 *
 * The columns compared with `now()` are `timestamptz` (see schema.prisma), so
 * the comparison is between two moments and does not depend on the TimeZone
 * setting of the database session.
 *
 * Stored timestamps follow the same rule. Every business timestamp is either
 * assigned `now()` in SQL (`paidAt`, `sentAt`, leases, outbox marks) or has
 * the column default `transaction_timestamp()`, which is `now()` (`createdAt`
 * of orders, payment attempts, emails and outbox rows, `Refund.requestedAt`):
 * Prisma's own `@default(now())` would be filled in with this instance's
 * clock. The one exception is `@updatedAt`, which Prisma sets itself; it is
 * shown, never compared. test/clock-skew.int-spec.ts checks each one against `now()`.
 */

/**
 * The current time on the database clock. Inside a transaction this is the
 * moment the transaction started, the same `now()` the deadline was set from
 * and the pay and expire conditions compare with. Outside one it is the start
 * of this statement, which is the present. `now()` rather than
 * `clock_timestamp()`: one definition of "now" for every deadline decision.
 */
export async function databaseNow(db: DbClient): Promise<Date> {
  const [{ now }] = await db.$queryRaw<[{ now: Date }]>`SELECT now() AS "now"`;
  return now;
}

export interface PaidOrder {
  customerId: string;
  paidAt: Date;
}

/** Marks the order paid and confirmed if it is still payable; null when it is not. */
export async function markPaidIfPayable(tx: DbClient, orderId: string): Promise<PaidOrder | null> {
  const rows = await tx.$queryRaw<PaidOrder[]>`
    UPDATE "Order"
    SET "paymentStatus" = 'paid', "status" = 'confirmed', "paidAt" = now(), "updatedAt" = now()
    WHERE "id" = ${orderId} AND "paymentStatus" = 'pending' AND "expiresAt" > now()
    RETURNING "customerId", "paidAt"`;
  return rows[0] ?? null;
}

export interface ExpiredOrder {
  customerId: string;
}

/**
 * Marks the order expired and cancelled if it is still unpaid and its deadline
 * has passed; null when it is not (paid, already expired, or not due yet).
 */
export async function markExpiredIfOverdue(
  tx: DbClient,
  orderId: string,
): Promise<ExpiredOrder | null> {
  const rows = await tx.$queryRaw<ExpiredOrder[]>`
    UPDATE "Order"
    SET "paymentStatus" = 'expired', "status" = 'cancelled', "updatedAt" = now()
    WHERE "id" = ${orderId} AND "paymentStatus" = 'pending' AND "expiresAt" <= now()
    RETURNING "customerId"`;
  return rows[0] ?? null;
}

export interface PaymentState {
  paymentStatus: PaymentStatus;
  /** `"expiresAt" <= now()` on the database clock. */
  deadlinePassed: boolean;
  /**
   * Milliseconds from the database's `now()` to the deadline, rounded up;
   * zero or negative once it has passed. A duration, not a moment, so it
   * means the same on a process whose own clock is wrong.
   */
  msUntilDeadline: number;
}

/**
 * Reads the payment state on the database clock and locks the order row until
 * the transaction ends, so the state cannot change under the caller. Null when
 * the order does not exist.
 */
export async function lockPaymentState(
  tx: DbClient,
  orderId: string,
): Promise<PaymentState | null> {
  const rows = await tx.$queryRaw<PaymentState[]>`
    SELECT "paymentStatus"::text AS "paymentStatus",
           "expiresAt" <= now() AS "deadlinePassed",
           ceil(extract(epoch FROM "expiresAt" - now()) * 1000)::float8 AS "msUntilDeadline"
    FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
  return rows[0] ?? null;
}
