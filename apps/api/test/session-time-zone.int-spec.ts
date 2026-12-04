import type { INestApplication } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import request from 'supertest';
import {
  lockPaymentState,
  markExpiredIfOverdue,
  markPaidIfPayable,
} from '../src/orders/payment-deadline';
import { createTestApp } from './helpers/app';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { setDeadline } from './helpers/orders';

/**
 * ONE CLOCK also means one reading of it. `now()` is a moment in time; a
 * column without a time zone is only a wall-clock reading, and Postgres
 * converts between the two with the session's `TimeZone` setting. A database
 * or role configured with anything but UTC would then expire orders hours
 * early or late. These tests run the deadline SQL in such a session.
 */
describe('deadlines in a database session that is not on UTC', () => {
  let app: INestApplication;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  const place = async (): Promise<string> => {
    const response = await request(app.getHttpServer())
      .post('/orders')
      .set('Idempotency-Key', `session-time-zone-key-${++keyCounter}`)
      .send({
        email: 'alice@example.test',
        items: [{ productId: 'prod_headphones', quantity: 1 }],
      });
    expect(response.status).toBe(201);
    return response.body.id as string;
  };
  /** Runs `work` in a transaction whose session is in the given time zone. */
  const inTimeZone = <T>(
    zone: 'Asia/Tokyo' | 'America/Los_Angeles',
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) =>
    db.$transaction(async (tx) => {
      // The name comes from the union above, never from input.
      await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`);
      return work(tx);
    });

  it('does not expire an order with 10 minutes left when the session is hours ahead of UTC', async () => {
    const orderId = await place();

    const { state, expired } = await inTimeZone('Asia/Tokyo', async (tx) => ({
      state: await lockPaymentState(tx, orderId),
      expired: await markExpiredIfOverdue(tx, orderId),
    }));

    expect(state?.deadlinePassed).toBe(false);
    expect(state?.msUntilDeadline).toBeGreaterThan(590_000);
    expect(state?.msUntilDeadline).toBeLessThanOrEqual(600_000);
    expect(expired).toBeNull();
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus).toBe(
      'pending',
    );
  });

  it('does not accept a payment after the deadline when the session is hours behind UTC', async () => {
    const orderId = await place();
    await setDeadline(orderId, -1_000);

    const paid = await inTimeZone('America/Los_Angeles', (tx) => markPaidIfPayable(tx, orderId));

    expect(paid).toBeNull();
  });

  it('stores the moment of payment, not the wall clock of the session', async () => {
    const orderId = await place();
    const before = await dbNow();

    await inTimeZone('Asia/Tokyo', (tx) => markPaidIfPayable(tx, orderId));

    // Read back through Prisma, as the API does.
    const { paidAt } = await db.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(paidAt?.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1);
    expect(paidAt?.getTime()).toBeLessThanOrEqual((await dbNow()).getTime());
  });

  it('has no timestamp column without a time zone', async () => {
    // Also catches a DateTime column added later without @db.Timestamptz(3).
    const columns = await db.$queryRaw<{ column: string }[]>`
      SELECT table_name || '.' || column_name AS "column"
      FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'
        AND table_name <> '_prisma_migrations'`;

    expect(columns.map(({ column }) => column)).toEqual([]);
  });
});
