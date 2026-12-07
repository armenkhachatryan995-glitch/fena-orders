import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';
import { releaseTogether } from './helpers/locks';

/**
 * Real parallel HTTP requests against a listening server, with no sleeps and
 * no hooks into the service. Every assertion holds for any interleaving, so a
 * correct implementation always passes.
 *
 * Firing requests together does not by itself prove that they overlapped: a
 * broken guard could pass by luck. The tests under "proven overlap" therefore
 * hold the contended row locked until every request is waiting on it (see
 * `releaseTogether`), which makes the race certain rather than likely.
 */
describe('POST /orders/:id/payments under concurrency', () => {
  let app: INestApplication;
  let baseUrl: string;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  const newKey = () => `payment-race-key-${++keyCounter}`;
  const place = async () => {
    const response = await request(baseUrl)
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({
        email: 'alice@example.test',
        items: [{ productId: 'prod_oak_table', quantity: 1 }],
        couponCode: 'SOFA20',
      });
    expect(response.status).toBe(201);
    return response.body.id as string;
  };
  const pay = (orderId: string, outcome: 'succeed' | 'fail', key = newKey()) =>
    request(baseUrl)
      .post(`/orders/${orderId}/payments`)
      .set('Idempotency-Key', key)
      .send({ outcome });
  const statuses = (responses: { status: number }[]) =>
    responses.map((response) => response.status).sort();

  /** What one successful payment, and only one, leaves behind. */
  const expectPaidExactlyOnce = async (orderId: string) => {
    const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
    expect(await db.paymentAttempt.count({ where: { outcome: 'succeeded' } })).toBe(1);
    const alice = await db.customer.findUniqueOrThrow({ where: { id: 'cus_alice' } });
    expect(alice.completedOrdersCount).toBe(1);
    expect(await db.emailNotification.count()).toBe(1);
    expect(await db.outboxEvent.count({ where: { type: 'order.paid' } })).toBe(1);
  };

  it('pays an order exactly once for 5 simultaneous payments with different keys', async () => {
    const orderId = await place();

    const responses = await Promise.all(Array.from({ length: 5 }, () => pay(orderId, 'succeed')));

    expect(statuses(responses)).toEqual([201, 409, 409, 409, 409]);
    for (const response of responses.filter(({ status }) => status === 409)) {
      expect(response.body.error.code).toBe('ORDER_NOT_PAYABLE');
    }
    await expectPaidExactlyOnce(orderId);
    expect(await db.paymentAttempt.count()).toBe(1);
  });

  it('records one attempt for 5 simultaneous payments with the same key', async () => {
    const orderId = await place();
    const key = newKey();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => pay(orderId, 'succeed', key)),
    );

    expect(statuses(responses)).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(responses.map((response) => response.body.attempt.id as string)).size).toBe(1);
    await expectPaidExactlyOnce(orderId);
    expect(await db.paymentAttempt.count()).toBe(1);
  });

  it('records one failed attempt for 5 simultaneous declines with the same key', async () => {
    const orderId = await place();
    const key = newKey();

    const responses = await Promise.all(Array.from({ length: 5 }, () => pay(orderId, 'fail', key)));

    expect(statuses(responses)).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(responses.map((response) => response.body.attempt.id as string)).size).toBe(1);
    expect(await db.paymentAttempt.count()).toBe(1);
    const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.paymentStatus).toBe('pending');
  });

  it('never records a decline after the payment when both arrive together', async () => {
    const orderId = await place();

    const responses = await Promise.all([
      ...Array.from({ length: 4 }, () => pay(orderId, 'fail')),
      ...Array.from({ length: 3 }, () => pay(orderId, 'succeed')),
    ]);

    // A decline either came first (201) or found the order paid (409).
    const successes = responses.slice(4);
    expect(statuses(successes)).toEqual([201, 409, 409]);
    const declines = responses.slice(0, 4);
    const recorded = declines.filter(({ status }) => status === 201).length;
    for (const response of declines.filter(({ status }) => status !== 201)) {
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('ORDER_NOT_PAYABLE');
    }
    expect(await db.paymentAttempt.count({ where: { outcome: 'failed' } })).toBe(recorded);
    await expectPaidExactlyOnce(orderId);
  });

  describe('proven overlap', () => {
    const lockOrder = (id: string) =>
      Prisma.sql`SELECT 1 FROM "Order" WHERE "id" = ${id} FOR UPDATE`;

    it('pays once when 5 payments all wait on the order row', async () => {
      const orderId = await place();

      const responses = await releaseTogether(lockOrder(orderId), 5, () =>
        Promise.all(Array.from({ length: 5 }, () => pay(orderId, 'succeed'))),
      );

      expect(statuses(responses)).toEqual([201, 409, 409, 409, 409]);
      for (const response of responses.filter(({ status }) => status === 409)) {
        expect(response.body.error.code).toBe('ORDER_NOT_PAYABLE');
      }
      await expectPaidExactlyOnce(orderId);
      expect(await db.paymentAttempt.count()).toBe(1);
    });

    it('records one payment for the same payment sent twice at once with one key', async () => {
      const orderId = await place();
      const key = newKey();

      const responses = await releaseTogether(lockOrder(orderId), 2, () =>
        Promise.all([pay(orderId, 'succeed', key), pay(orderId, 'succeed', key)]),
      );

      // The second found the order paid, and the attempt under its key: a replay.
      expect(statuses(responses)).toEqual([200, 201]);
      expect(responses[0]!.body.attempt.id).toBe(responses[1]!.body.attempt.id);
      await expectPaidExactlyOnce(orderId);
      expect(await db.paymentAttempt.count()).toBe(1);
    });

    it('never refunds an order whose payment and refund request arrive together', async () => {
      const orderId = await place();

      const [payment, refund] = await releaseTogether(lockOrder(orderId), 2, () =>
        Promise.all([
          pay(orderId, 'succeed'),
          request(baseUrl).post(`/orders/${orderId}/refund`).send(),
        ]),
      );

      // The refund request saw the order before it was paid (its guard needs
      // `paid`, and matched nothing): refused, and nothing of it is stored.
      expect(payment.status).toBe(201);
      expect(refund.status).toBe(409);
      expect(refund.body.error.code).toBe('ORDER_NOT_REFUNDABLE');
      await expectPaidExactlyOnce(orderId);
      expect(await db.refund.count()).toBe(0);
      expect(await db.outboxEvent.count({ where: { type: 'refund.requested' } })).toBe(0);
    });

    it('records one attempt when a payment and a decline share an idempotency key', async () => {
      const orderId = await place();
      const key = newKey();

      const [success, decline] = await releaseTogether(lockOrder(orderId), 2, () =>
        Promise.all([pay(orderId, 'succeed', key), pay(orderId, 'fail', key)]),
      );

      expect(statuses([success, decline])).toEqual([201, 409]);
      const [winner, loser] = success.status === 201 ? [success, decline] : [decline, success];
      expect(loser.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await db.paymentAttempt.count()).toBe(1);
      // The order is in the state the one recorded attempt leads to.
      const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(order.paymentStatus).toBe(winner === success ? 'paid' : 'pending');
      expect(await db.outboxEvent.count({ where: { type: 'order.paid' } })).toBe(
        winner === success ? 1 : 0,
      );
    });
  });
});
