import { randomUUID } from 'node:crypto';
import { db } from './db';

/**
 * Inserts `count` bare pending orders of Alice whose deadline passed
 * `secondsAgo` seconds ago, with a pending refund requested as long ago when
 * `withRefund`: rows for a sweep to find, quickly and in bulk. They have no
 * lines; tests make the sweep fail on them on purpose.
 */
export async function insertOverdueOrders(
  count: number,
  secondsAgo: number,
  { withRefund = false } = {},
): Promise<string[]> {
  const ids = Array.from({ length: count }, () => randomUUID());
  const [{ at }] = await db.$queryRaw<[{ at: Date }]>`
    SELECT now() - ${secondsAgo}::int * interval '1 second' AS "at"`;
  await db.order.createMany({
    data: ids.map((id) => ({
      id,
      customerId: 'cus_alice',
      currency: 'GBP' as const,
      deliveryCountry: 'GB' as const,
      vatRateBps: 2000,
      subtotalMinor: 100,
      discountMinor: 0,
      vatMinor: 20,
      totalMinor: 120,
      paymentStatus: withRefund ? ('refund_pending' as const) : ('pending' as const),
      expiresAt: at,
      idempotencyKey: `poison-${id}`,
      requestHash: 'poison',
    })),
  });
  if (withRefund) {
    await db.refund.createMany({
      data: ids.map((orderId) => ({ orderId, amountMinor: 120, requestedAt: at })),
    });
  }
  return ids;
}
