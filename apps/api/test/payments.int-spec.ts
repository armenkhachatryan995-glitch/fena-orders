import { type AddressInfo, type Server, createServer } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { setDeadline } from './helpers/orders';

describe('POST /orders/:id/payments', () => {
  let app: INestApplication;
  let smtp: Server;
  let smtpConnections = 0;
  let keyCounter = 0;
  const originalSmtpPort = process.env.SMTP_PORT;

  beforeAll(async () => {
    // A stand-in for the mail server: it only counts who connects.
    smtp = createServer((socket) => {
      smtpConnections += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    process.env.SMTP_PORT = String((smtp.address() as AddressInfo).port);
    app = await createTestApp();
  });

  beforeEach(async () => {
    smtpConnections = 0;
    await resetDb();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
    await new Promise((resolve) => smtp.close(resolve));
    process.env.SMTP_PORT = originalSmtpPort;
  });

  type Outcome = 'succeed' | 'fail';
  const newKey = () => `payment-test-key-${++keyCounter}`;
  const item = (productId: string, quantity = 1) => ({ productId, quantity });
  /** Places an order through the API and returns the response body. */
  const place = async (
    email = 'alice@example.test',
    items: object[] = [item('prod_oak_table')],
    couponCode?: string,
  ) => {
    const response = await request(app.getHttpServer())
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({ email, items, couponCode });
    expect(response.status).toBe(201);
    return response.body as { id: string; [field: string]: unknown };
  };
  const pay = (orderId: string, outcome: Outcome | unknown, key: string | null = newKey()) => {
    const call = request(app.getHttpServer()).post(`/orders/${orderId}/payments`);
    if (key !== null) void call.set('Idempotency-Key', key);
    return call.send({ outcome } as object);
  };
  const customer = (id: string) => db.customer.findUniqueOrThrow({ where: { id } });
  const paidEvents = () => db.outboxEvent.findMany({ where: { type: 'order.paid' } });

  describe('a successful payment', () => {
    it('answers 201 with the paid, confirmed order and the attempt', async () => {
      const order = await place();
      const before = (await dbNow()).getTime();

      const response = await pay(order.id, 'succeed');

      expect(response.status).toBe(201);
      expect(response.body.attempt).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        outcome: 'succeeded',
        failureReason: null,
        createdAt: expect.any(String),
      });
      expect(response.body.order).toMatchObject({
        id: order.id,
        status: 'confirmed',
        paymentStatus: 'paid',
        secondsUntilExpiry: 0,
        paymentAttempts: [response.body.attempt],
        emails: [{ type: 'order_confirmation', status: 'pending', attempts: 0, sentAt: null }],
        availableActions: ['refund'],
      });
      // paidAt comes from the database clock, and so do the bounds; the column
      // rounds to a millisecond, hence the 1 ms of slack.
      const paidAt = new Date(response.body.order.paidAt as string).getTime();
      expect(paidAt).toBeGreaterThanOrEqual(before - 1);
      expect(paidAt).toBeLessThanOrEqual((await dbNow()).getTime() + 1);
    });

    it('returns the order in the same shape as GET /orders/:id', async () => {
      const order = await place();

      const response = await pay(order.id, 'succeed');
      const detail = await request(app.getHttpServer()).get(`/orders/${order.id}`);

      expect(response.body.order).toEqual(detail.body);
    });

    it.each<Outcome>(['succeed', 'fail'])(
      "does not return the customer's email (%s)",
      async (outcome) => {
        const order = await place();

        const response = await pay(order.id, outcome);

        expect(response.status).toBe(201);
        expect(response.body.order.customer).toEqual({ name: 'Alice Carter' });
        expect(JSON.stringify(response.body)).not.toContain('alice@example.test');
      },
    );

    it('stores the paid order and one succeeded attempt', async () => {
      const order = await place();

      await pay(order.id, 'succeed');

      const stored = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
      expect(stored.paidAt).toBeInstanceOf(Date);
      const attempts = await db.paymentAttempt.findMany({ where: { orderId: order.id } });
      expect(attempts).toHaveLength(1);
      expect(attempts[0]).toMatchObject({ outcome: 'succeeded', failureReason: null });
    });

    it('consumes the coupon and keeps it tied to the order', async () => {
      const order = await place('alice@example.test', [item('prod_oak_table')], 'SOFA20');

      await pay(order.id, 'succeed');

      const coupon = await db.discountCoupon.findUniqueOrThrow({
        where: { customerId_code: { customerId: 'cus_alice', code: 'SOFA20' } },
      });
      expect(coupon.usedAt).toBeInstanceOf(Date);
      expect(coupon.reservedByOrderId).toBe(order.id);
      // The customer's other coupon is untouched.
      const other = await db.discountCoupon.findUniqueOrThrow({
        where: { customerId_code: { customerId: 'cus_alice', code: 'WELCOME10' } },
      });
      expect(other).toMatchObject({ usedAt: null, reservedByOrderId: null });
    });

    it('counts one completed order for the customer and none for the others', async () => {
      const order = await place();

      await pay(order.id, 'succeed');

      expect(await customer('cus_alice')).toMatchObject({
        completedOrdersCount: 1,
        abandonedOrdersCount: 0,
      });
      expect((await customer('cus_emma')).completedOrdersCount).toBe(0);
    });

    it('writes one order.paid outbox event and a pending confirmation email', async () => {
      const order = await place();

      await pay(order.id, 'succeed');

      const events = await paidEvents();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ payload: { orderId: order.id }, publishedAt: null });
      expect(await db.emailNotification.findMany()).toEqual([
        expect.objectContaining({
          orderId: order.id,
          type: 'order_confirmation',
          status: 'pending',
          attempts: 0,
          sentAt: null,
        }),
      ]);
    });

    it('returns before any email is sent: nothing connects to the mail server', async () => {
      const order = await place();

      const response = await pay(order.id, 'succeed');

      expect(response.status).toBe(201);
      expect(smtpConnections).toBe(0);
      const [notification] = await db.emailNotification.findMany();
      expect(notification).toMatchObject({ status: 'pending', attempts: 0, sentAt: null });
    });

    it('does not change stock', async () => {
      const order = await place();

      await pay(order.id, 'succeed');

      // Seed stock 12, one reserved at creation.
      expect(
        (await db.product.findUniqueOrThrow({ where: { id: 'prod_oak_table' } })).inStock,
      ).toBe(11);
    });
  });

  describe('a failed payment', () => {
    it('answers 201 with the failed attempt and leaves the order pending', async () => {
      const order = await place('alice@example.test', [item('prod_oak_table')], 'SOFA20');

      const response = await pay(order.id, 'fail');

      expect(response.status).toBe(201);
      expect(response.body.attempt).toMatchObject({
        outcome: 'failed',
        failureReason: 'Simulated decline',
      });
      expect(response.body.order).toMatchObject({
        id: order.id,
        status: 'open',
        paymentStatus: 'pending',
        paidAt: null,
        paymentAttempts: [response.body.attempt],
        emails: [],
        availableActions: ['pay'],
      });
    });

    it('changes no counter, coupon, email or outbox row', async () => {
      const order = await place('alice@example.test', [item('prod_oak_table')], 'SOFA20');

      await pay(order.id, 'fail');

      expect(await customer('cus_alice')).toMatchObject({
        completedOrdersCount: 0,
        abandonedOrdersCount: 0,
      });
      const coupon = await db.discountCoupon.findUniqueOrThrow({
        where: { customerId_code: { customerId: 'cus_alice', code: 'SOFA20' } },
      });
      expect(coupon).toMatchObject({ usedAt: null, reservedByOrderId: order.id });
      expect(await paidEvents()).toHaveLength(0);
      expect(await db.emailNotification.count()).toBe(0);
      expect(await db.paymentAttempt.count()).toBe(1);
    });

    it('can be followed by a successful payment', async () => {
      const order = await place();
      await pay(order.id, 'fail');
      await pay(order.id, 'fail');

      const response = await pay(order.id, 'succeed');

      expect(response.status).toBe(201);
      expect(response.body.order).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
      const outcomes = (response.body.order.paymentAttempts as { outcome: string }[]).map(
        ({ outcome }) => outcome,
      );
      expect([...outcomes].sort()).toEqual(['failed', 'failed', 'succeeded']);
      expect((await customer('cus_alice')).completedOrdersCount).toBe(1);
      expect(await paidEvents()).toHaveLength(1);
    });
  });

  describe('an order that cannot be paid', () => {
    const expectNothingRecorded = async () => {
      expect(await db.paymentAttempt.count()).toBe(0);
      expect(await paidEvents()).toHaveLength(0);
      expect(await db.emailNotification.count()).toBe(0);
      expect((await customer('cus_alice')).completedOrdersCount).toBe(0);
    };

    it.each<Outcome>(['succeed', 'fail'])(
      'answers 404 ORDER_NOT_FOUND for an unknown order (%s)',
      async (outcome) => {
        const response = await pay('3f2b8a52-7d0e-4c58-9c1c-0a4f5a4f2a10', outcome);

        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('ORDER_NOT_FOUND');
        await expectNothingRecorded();
      },
    );

    it.each<Outcome>(['succeed', 'fail'])(
      'answers 404 ORDER_NOT_FOUND for an id that is not a UUID (%s)',
      async (outcome) => {
        const response = await pay('not-an-order', outcome);

        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('ORDER_NOT_FOUND');
        await expectNothingRecorded();
      },
    );

    it.each<Outcome>(['succeed', 'fail'])(
      'answers 409 ORDER_EXPIRED after expiresAt even while still pending (%s)',
      async (outcome) => {
        const order = await place();
        await setDeadline(order.id, -60_000);

        const response = await pay(order.id, outcome);

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('ORDER_EXPIRED');
        await expectNothingRecorded();
        const stored = await db.order.findUniqueOrThrow({ where: { id: order.id } });
        expect(stored).toMatchObject({ status: 'open', paymentStatus: 'pending', paidAt: null });
      },
    );

    it.each<Outcome>(['succeed', 'fail'])(
      'answers 409 ORDER_EXPIRED for an order already marked expired (%s)',
      async (outcome) => {
        const order = await place();
        await db.order.update({
          where: { id: order.id },
          data: { paymentStatus: 'expired', status: 'cancelled' },
        });
        await setDeadline(order.id, -60_000);

        const response = await pay(order.id, outcome);

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('ORDER_EXPIRED');
        await expectNothingRecorded();
      },
    );

    it.each<Outcome>(['succeed', 'fail'])(
      'answers 409 ORDER_NOT_PAYABLE for a paid order and records nothing more (%s)',
      async (outcome) => {
        const order = await place();
        await pay(order.id, 'succeed');

        const response = await pay(order.id, outcome);

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('ORDER_NOT_PAYABLE');
        expect(await db.paymentAttempt.count()).toBe(1);
        expect(await paidEvents()).toHaveLength(1);
        expect(await db.emailNotification.count()).toBe(1);
        expect((await customer('cus_alice')).completedOrdersCount).toBe(1);
      },
    );

    it.each(['refund_pending', 'refunded'] as const)(
      'answers 409 ORDER_NOT_PAYABLE for a %s order',
      async (paymentStatus) => {
        const order = await place();
        await db.order.update({ where: { id: order.id }, data: { paymentStatus } });

        const response = await pay(order.id, 'succeed');

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('ORDER_NOT_PAYABLE');
        await expectNothingRecorded();
      },
    );
  });

  describe('failed attempts', () => {
    /** MAX_FAILED_PAYMENT_ATTEMPTS in @fena/shared. */
    const LIMIT = 10;
    const failTimes = async (orderId: string, times: number) => {
      for (let i = 0; i < times; i++) expect((await pay(orderId, 'fail')).status).toBe(201);
    };

    it('are limited per order: after the tenth the order cannot be paid any more', async () => {
      const order = await place();
      await failTimes(order.id, LIMIT - 1);
      const tenth = await pay(order.id, 'fail');
      expect(tenth.status).toBe(201);
      // The order says so at once: no "pay" action, no countdown.
      expect(tenth.body.order).toMatchObject({
        paymentStatus: 'pending',
        availableActions: [],
        secondsUntilExpiry: 0,
      });

      for (const outcome of ['fail', 'succeed'] as const) {
        const response = await pay(order.id, outcome);
        expect(response.status).toBe(409);
        expect(response.body.error).toMatchObject({
          code: 'TOO_MANY_PAYMENT_ATTEMPTS',
          details: { maxFailedAttempts: LIMIT },
        });
      }
      expect(await db.paymentAttempt.count()).toBe(LIMIT);
      expect(await paidEvents()).toHaveLength(0);
      expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
        paymentStatus: 'pending',
        paidAt: null,
      });
    });

    it('still replay with the same key after the limit', async () => {
      const order = await place();
      await failTimes(order.id, LIMIT - 1);
      const key = newKey();
      expect((await pay(order.id, 'fail', key)).status).toBe(201);

      expect((await pay(order.id, 'fail', key)).status).toBe(200);
    });

    it('are shown newest first, at most the latest 20', async () => {
      const order = await place();
      // Written directly: older orders may hold more attempts than the limit allows now.
      const start = await dbNow(-60_000);
      await db.paymentAttempt.createMany({
        data: Array.from({ length: 25 }, (_, i) => ({
          orderId: order.id,
          outcome: 'failed' as const,
          failureReason: `attempt ${i + 1}`,
          idempotencyKey: `shown-${i + 1}`,
          createdAt: new Date(start.getTime() + i * 1_000),
        })),
      });

      const response = await request(app.getHttpServer()).get(`/orders/${order.id}`);

      const reasons = response.body.paymentAttempts.map(
        (attempt: { failureReason: string }) => attempt.failureReason,
      );
      expect(reasons).toHaveLength(20);
      expect(reasons[0]).toBe('attempt 25');
      expect(reasons[19]).toBe('attempt 6');
    });
  });

  describe('Idempotency-Key', () => {
    it('answers 400 IDEMPOTENCY_KEY_REQUIRED without the header', async () => {
      const order = await place();

      const response = await pay(order.id, 'succeed', null);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(await db.paymentAttempt.count()).toBe(0);
    });

    it.each(['short', 'fifteen-chars-x'])(
      'answers 422 VALIDATION_FAILED for the too short key %p',
      async (key) => {
        const order = await place();

        const response = await pay(order.id, 'succeed', key);

        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
        expect(await db.paymentAttempt.count()).toBe(0);
      },
    );

    it('replays the successful payment with 200: one attempt, counted once', async () => {
      const order = await place();
      const key = newKey();

      const first = await pay(order.id, 'succeed', key);
      // The order is no longer payable here: a replay must still be answered.
      const second = await pay(order.id, 'succeed', key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.attempt).toEqual(first.body.attempt);
      expect(second.body.order).toEqual(first.body.order);
      expect(await db.paymentAttempt.count()).toBe(1);
      expect((await customer('cus_alice')).completedOrdersCount).toBe(1);
      expect(await paidEvents()).toHaveLength(1);
      expect(await db.emailNotification.count()).toBe(1);
    });

    it('replays a failed payment with 200 without recording a second attempt', async () => {
      const order = await place();
      const key = newKey();

      const first = await pay(order.id, 'fail', key);
      const second = await pay(order.id, 'fail', key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.attempt).toEqual(first.body.attempt);
      expect(await db.paymentAttempt.count()).toBe(1);
    });

    it('replays a failed payment even after the order expired', async () => {
      const order = await place();
      const key = newKey();
      const first = await pay(order.id, 'fail', key);
      await setDeadline(order.id, -60_000);

      const second = await pay(order.id, 'fail', key);

      expect(second.status).toBe(200);
      expect(second.body.attempt).toEqual(first.body.attempt);
      expect(second.body.order.availableActions).toEqual([]);
    });

    it('answers 409 IDEMPOTENCY_KEY_REUSED for the same key on another order', async () => {
      const paid = await place();
      const other = await place('emma@example.test', [item('prod_headphones')]);
      const key = newKey();
      await pay(paid.id, 'succeed', key);

      const response = await pay(other.id, 'succeed', key);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      const stored = await db.order.findUniqueOrThrow({ where: { id: other.id } });
      expect(stored.paymentStatus).toBe('pending');
      expect(await db.paymentAttempt.count()).toBe(1);
      expect((await customer('cus_emma')).completedOrdersCount).toBe(0);
    });

    it('answers 409 IDEMPOTENCY_KEY_REUSED for the same key with another outcome', async () => {
      const order = await place();
      const key = newKey();
      await pay(order.id, 'fail', key);

      const response = await pay(order.id, 'succeed', key);

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      const stored = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect(stored.paymentStatus).toBe('pending');
      expect(await db.paymentAttempt.count()).toBe(1);
    });
  });

  describe('request validation', () => {
    it.each([['pay'], [''], [null], [undefined], [1]])(
      'answers 422 VALIDATION_FAILED for outcome %p',
      async (outcome) => {
        const order = await place();

        const response = await pay(order.id, outcome);

        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
        expect(await db.paymentAttempt.count()).toBe(0);
      },
    );

    it('rejects unknown fields', async () => {
      const order = await place();

      const response = await request(app.getHttpServer())
        .post(`/orders/${order.id}/payments`)
        .set('Idempotency-Key', newKey())
        .send({ outcome: 'succeed', amountMinor: 1 });

      expect(response.status).toBe(422);
      expect(await db.paymentAttempt.count()).toBe(0);
    });
  });
});
