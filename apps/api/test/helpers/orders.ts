import { db } from './db';

/** Moves the payment deadline of an order, measured on the database clock. */
export async function setDeadline(orderId: string, millisecondsFromNow: number): Promise<void> {
  const updated = await db.$executeRaw`
    UPDATE "Order"
    SET "expiresAt" = now() + ${millisecondsFromNow}::int * interval '1 millisecond'
    WHERE "id" = ${orderId}`;
  if (updated !== 1) throw new Error(`Order ${orderId} not found`);
}

/** Whether the deadline of the order has passed on the database clock. */
export async function isOverdue(orderId: string): Promise<boolean> {
  const [row] = await db.$queryRaw<{ overdue: boolean }[]>`
    SELECT "expiresAt" <= now() AS overdue FROM "Order" WHERE "id" = ${orderId}`;
  if (!row) throw new Error(`Order ${orderId} not found`);
  return row.overdue;
}

export async function stockOf(productId: string): Promise<number> {
  const product = await db.product.findUniqueOrThrow({ where: { id: productId } });
  return product.inStock;
}
