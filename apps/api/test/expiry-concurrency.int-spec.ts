import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { type ExpiryOutcome, ExpiryService } from '../src/expiry/expiry.service';
import { RefundProcessingService } from '../src/refunds/refund-processing.service';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';
import { releaseTogether, waitForBlocked } from './helpers/locks';
import { isOverdue, setDeadline, stockOf } from './helpers/orders';
import { closeQueues, resetQueues, waitFor } from './helpers/queues';
import { createTestWorker } from './helpers/worker';

const OAK_TABLE_STOCK = 12;
const QUANTITY = 2;

/**
 * "Pay and expire at the same moment: only one wins."
 *
 * A real payment request over HTTP races a real `expireOrder` call, the one
 * the expiry job and the sweep make. The two transitions are mirror
 * conditions on one clock (see payment-deadline.ts), so on which side of the
 * deadline a transaction starts decides what it may do; when one starts on
 * each side, the order's row lock decides.
 *
 * Tests under "proven overlap" hold the order row until both sides are
 * waiting inside their transactions (`releaseTogether`), so they certainly
 * run at the same time. Where only one side's condition is true on the clock,
 * the other side's guarded UPDATE matches nothing at once, without waiting:
 * it waits later, in `lockPaymentState`, to read why. Those tests show that
 * the clock decides however the two overlap. Only the third test has both
 * conditions true and both sides waiting at their guarded UPDATE, where the
 * row lock decides. Where the winner depends on timing, the tests assert
 * what must hold for either winner and never a particular winner.
 */
describe('payment against expiry', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let expiry: ExpiryService;
  let baseUrl: string;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    // Built, not started: no relay, sweep or job worker interferes.
    worker = await createTestWorker();
    expiry = worker.get(ExpiryService);
  });

  beforeEach(async () => {
    await resetDb();
    await resetQueues();
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
    await closeQueues();
    await closeDb();
  });

  const newKey = () => `expiry-race-key-${++keyCounter}`;
  const place = async (): Promise<string> => {
    const response = await request(baseUrl)
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({
        email: 'alice@example.test',
        items: [{ productId: 'prod_oak_table', quantity: QUANTITY }],
        couponCode: 'SOFA20',
      });
    expect(response.status).toBe(201);
    return response.body.id as string;
  };
  /** Sends the request now (a supertest request is only sent once it is awaited). */
  const pay = (orderId: string): Promise<request.Response> =>
    request(baseUrl)
      .post(`/orders/${orderId}/payments`)
      .set('Idempotency-Key', newKey())
      .send({ outcome: 'succeed' })
      .then((response) => response);
  /** A real `expireOrder` call, reduced to its outcome. */
  const expire = (orderId: string): Promise<ExpiryOutcome> =>
    expiry.expireOrder(orderId).then(({ outcome }) => outcome);
  /** What the expiry job does: an early call is repeated until the order is due. */
  const expireWhenDue = (orderId: string): Promise<ExpiryOutcome> =>
    waitFor(
      async () => {
        const outcome = await expire(orderId);
        return outcome === 'not_due' ? undefined : outcome;
      },
      10_000,
      `order ${orderId} to be due`,
    );
  const lockOrder = (id: string) => Prisma.sql`SELECT 1 FROM "Order" WHERE "id" = ${id} FOR UPDATE`;

  /**
   * The whole state after the race, for either winner: the order is paid or
   * expired, never both and never neither, and stock, coupon, counters,
   * payment attempts, email and outbox all tell the same story.
   */
  const expectOneConsistentWinner = async (
    orderId: string,
    payment: request.Response,
    expiryOutcome: ExpiryOutcome,
  ): Promise<'paid' | 'expired'> => {
    const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
    const state = {
      payment: payment.status === 201 ? 201 : [payment.status, payment.body.error?.code],
      expiryOutcome,
      status: order.status,
      paid: order.paidAt !== null,
      stock: await stockOf('prod_oak_table'),
      coupon: await db.discountCoupon
        .findFirstOrThrow({ where: { customerId: 'cus_alice', code: 'SOFA20' } })
        .then(({ reservedByOrderId, usedAt }) => ({ reservedByOrderId, used: usedAt !== null })),
      counters: await db.customer
        .findUniqueOrThrow({ where: { id: 'cus_alice' } })
        .then(({ completedOrdersCount, abandonedOrdersCount }) => ({
          completedOrdersCount,
          abandonedOrdersCount,
        })),
      succeededAttempts: await db.paymentAttempt.count({ where: { outcome: 'succeeded' } }),
      attempts: await db.paymentAttempt.count(),
      emails: await db.emailNotification.count(),
      paidEvents: await db.outboxEvent.count({ where: { type: 'order.paid' } }),
    };

    if (order.paymentStatus === 'paid') {
      expect(state).toEqual({
        payment: 201,
        expiryOutcome: 'not_pending',
        status: 'confirmed',
        paid: true,
        stock: OAK_TABLE_STOCK - QUANTITY,
        coupon: { reservedByOrderId: orderId, used: true },
        counters: { completedOrdersCount: 1, abandonedOrdersCount: 0 },
        succeededAttempts: 1,
        attempts: 1,
        emails: 1,
        paidEvents: 1,
      });
      return 'paid';
    }
    expect(order.paymentStatus).toBe('expired');
    expect(state).toEqual({
      payment: [409, 'ORDER_EXPIRED'],
      expiryOutcome: 'expired',
      status: 'cancelled',
      paid: false,
      stock: OAK_TABLE_STOCK,
      coupon: { reservedByOrderId: null, used: false },
      counters: { completedOrdersCount: 0, abandonedOrdersCount: 1 },
      succeededAttempts: 0,
      attempts: 0,
      emails: 0,
      paidEvents: 0,
    });
    return 'expired';
  };

  describe('proven overlap', () => {
    it('always expires an overdue order: the clock refuses the payment before any lock', async () => {
      const orderId = await place();
      await setDeadline(orderId, -1_000);

      const [payment, outcome] = await releaseTogether(lockOrder(orderId), 2, () =>
        Promise.all([pay(orderId), expire(orderId)]),
      );

      expect(await expectOneConsistentWinner(orderId, payment, outcome)).toBe('expired');
    });

    it('always pays an order that is not due: the clock stops the expiry before any lock', async () => {
      const orderId = await place();

      const [payment, outcome] = await releaseTogether(lockOrder(orderId), 2, () =>
        Promise.all([pay(orderId), expire(orderId)]),
      );

      expect(payment.status).toBe(201);
      // The expiry looked before or after the payment; either way it backed off.
      expect(['not_due', 'not_pending']).toContain(outcome);
      const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(order).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
      expect(await stockOf('prod_oak_table')).toBe(OAK_TABLE_STOCK - QUANTITY);
      const alice = await db.customer.findUniqueOrThrow({ where: { id: 'cus_alice' } });
      expect(alice).toMatchObject({ completedOrdersCount: 1, abandonedOrdersCount: 0 });
    });

    it('lets the row lock pick one when a payment from before the deadline meets an expiry from after it', async () => {
      const orderId = await place();
      await setDeadline(orderId, 1_500);

      // Both conditions are true at once, each on its own transaction's
      // clock: the payment started before the deadline, the expiry after it.
      // Both wait on the order row; only the row lock is left to decide.
      const [payment, outcome] = await releaseTogether(lockOrder(orderId), 2, async () => {
        const paying = pay(orderId);
        await waitForBlocked(1); // the payment is in its transaction, on time
        expect(await isOverdue(orderId)).toBe(false);
        await waitFor(
          async () => ((await isOverdue(orderId)) ? true : undefined),
          10_000,
          'the deadline to pass',
        );
        const expiring = expire(orderId);
        return Promise.all([paying, expiring]);
      });

      await expectOneConsistentWinner(orderId, payment, outcome);
    });
  });

  /**
   * A smoke test, not a proof: nothing here forces the two transactions to
   * overlap, and in most iterations one simply finishes before the other
   * starts. What it adds is variety of timing around the deadline, each run
   * checked for a consistent end state. The overlap itself is proven by the
   * tests under "proven overlap" above.
   */
  it('ends each of 25 unsynchronised runs around the deadline with one consistent winner', async () => {
    const winners = { paid: 0, expired: 0 };

    for (let iteration = 0; iteration < 25; iteration++) {
      await resetDb();
      const orderId = await place();
      // Due in about 30 ms: the payment and the expiry start around the deadline.
      await setDeadline(orderId, 20 + (iteration % 5) * 5);

      const [payment, outcome] = await Promise.all([pay(orderId), expireWhenDue(orderId)]);

      winners[await expectOneConsistentWinner(orderId, payment, outcome)]++;
    }

    expect(winners.paid + winners.expired).toBe(25);
  }, 120_000);

  it('takes and gives back the same stock at once without a deadlock: a new order, an expiry and a refund', async () => {
    const both = [
      { productId: 'prod_oak_table', quantity: 2 },
      { productId: 'prod_headphones', quantity: 1 },
    ];
    const createBoth = (items = both) =>
      request(baseUrl)
        .post('/orders')
        .set('Idempotency-Key', newKey())
        .send({ email: 'alice@example.test', items })
        .then((response) => response);
    const overdue = (await createBoth()).body.id as string;
    await setDeadline(overdue, -1_000);
    const refunding = (await createBoth()).body.id as string;
    expect((await pay(refunding)).status).toBe(201);
    expect((await request(baseUrl).post(`/orders/${refunding}/refund`)).status).toBe(202);
    const before = {
      table: await stockOf('prod_oak_table'),
      phones: await stockOf('prod_headphones'),
    };
    const refunds = worker.get(RefundProcessingService);

    // All three wait on the first product row in lock order (headphones), then
    // go on to the oak table: the same rows, taken in the same order.
    const lockFirstProduct = Prisma.sql`
      SELECT 1 FROM "Product" WHERE "id" = 'prod_headphones' FOR UPDATE`;
    const [created, expired, refunded] = await releaseTogether(lockFirstProduct, 3, () =>
      Promise.all([createBoth([...both].reverse()), expire(overdue), refunds.complete(refunding)]),
    );

    expect([created.status, expired, refunded]).toEqual([201, 'expired', 'completed']);
    // Two orders gave theirs back, one took the same again.
    expect(await stockOf('prod_oak_table')).toBe(before.table + 2);
    expect(await stockOf('prod_headphones')).toBe(before.phones + 1);
  });

  it('expires an order once for 5 simultaneous expiry calls', async () => {
    const orderId = await place();
    await setDeadline(orderId, -1_000);

    const outcomes = await releaseTogether(lockOrder(orderId), 5, () =>
      Promise.all(Array.from({ length: 5 }, () => expire(orderId))),
    );

    expect([...outcomes].sort()).toEqual([
      'expired',
      'not_pending',
      'not_pending',
      'not_pending',
      'not_pending',
    ]);
    expect(await stockOf('prod_oak_table')).toBe(OAK_TABLE_STOCK);
    const alice = await db.customer.findUniqueOrThrow({ where: { id: 'cus_alice' } });
    expect(alice.abandonedOrdersCount).toBe(1);
  });
});
