import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import type { Job } from 'bullmq';
import request from 'supertest';
import { StockService } from '../src/catalog/stock.service';
import { ENV } from '../src/config/config.module';
import { loadEnv } from '../src/config/env';
import { ExpiryService } from '../src/expiry/expiry.service';
import { MAILER } from '../src/notifications/mailer';
import { OutboxService } from '../src/outbox/outbox.service';
import { QUEUE } from '../src/queues/queue-names';
import { RefundProcessingService } from '../src/refunds/refund-processing.service';
import { RefundProcessor } from '../src/refunds/refund.processor';
import { createTestApp } from './helpers/app';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { releaseTogether } from './helpers/locks';
import { FakeMailer } from './helpers/mailer';
import { setDeadline, stockOf } from './helpers/orders';
import { closeQueues, resetQueues, testQueues, waitFor } from './helpers/queues';
import { createTestWorker } from './helpers/worker';

/** Seed stock of the two products every test order contains. */
const OAK_TABLE_STOCK = 12;
const HEADPHONES_STOCK = 30;

describe('refunds', () => {
  let app: INestApplication;
  let baseUrl: string;
  /** Built, not started: tests call the services by hand. */
  let worker: TestingModule;
  let processing: RefundProcessingService;
  let keyCounter = 0;

  const createWorker = (start = false, env: Partial<ReturnType<typeof loadEnv>> = {}) =>
    createTestWorker({
      start,
      customize: (builder) =>
        builder
          .overrideProvider(MAILER)
          .useValue(new FakeMailer())
          .overrideProvider(ENV)
          .useValue({ ...loadEnv(), ...env }),
    });

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    worker = await createWorker();
    processing = worker.get(RefundProcessingService);
  });

  beforeEach(async () => {
    await resetDb();
    await resetQueues();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
    await closeQueues();
    await closeDb();
  });

  const newKey = () => `refund-test-key-${++keyCounter}`;
  /** 2 oak tables and 3 headphones for Alice, with her single-use furniture coupon. */
  const place = async (): Promise<string> => {
    const response = await request(baseUrl)
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({
        email: 'alice@example.test',
        items: [
          { productId: 'prod_oak_table', quantity: 2 },
          { productId: 'prod_headphones', quantity: 3 },
        ],
        couponCode: 'SOFA20',
      });
    expect(response.status).toBe(201);
    return response.body.id as string;
  };
  const pay = async (orderId: string): Promise<void> => {
    const response = await request(baseUrl)
      .post(`/orders/${orderId}/payments`)
      .set('Idempotency-Key', newKey())
      .send({ outcome: 'succeed' });
    expect(response.status).toBe(201);
  };
  const placeAndPay = async (): Promise<string> => {
    const orderId = await place();
    await pay(orderId);
    return orderId;
  };
  /** Sends the request now (a supertest request is only sent once it is awaited). */
  const refund = (orderId: string): Promise<request.Response> =>
    request(baseUrl)
      .post(`/orders/${orderId}/refund`)
      .then((response) => response);
  const placePayAndRequestRefund = async (): Promise<string> => {
    const orderId = await placeAndPay();
    expect((await refund(orderId)).status).toBe(202);
    return orderId;
  };
  const order = (id: string) => db.order.findUniqueOrThrow({ where: { id } });
  const refundOf = (orderId: string) => db.refund.findUnique({ where: { orderId } });
  const refundEvents = () => db.outboxEvent.findMany({ where: { type: 'refund.requested' } });
  const alice = () => db.customer.findUniqueOrThrow({ where: { id: 'cus_alice' } });
  const coupon = () =>
    db.discountCoupon.findFirstOrThrow({ where: { customerId: 'cus_alice', code: 'SOFA20' } });
  const stock = async () => ({
    table: await stockOf('prod_oak_table'),
    headphones: await stockOf('prod_headphones'),
  });
  const RESERVED = { table: OAK_TABLE_STOCK - 2, headphones: HEADPHONES_STOCK - 3 };
  const RETURNED = { table: OAK_TABLE_STOCK, headphones: HEADPHONES_STOCK };

  describe('POST /orders/:id/refund', () => {
    it('accepts a refund of a paid order: refund pending for the full amount, event written', async () => {
      const orderId = await placeAndPay();
      const { totalMinor } = await order(orderId);
      const before = await dbNow();

      const response = await refund(orderId);

      expect(response.status).toBe(202);
      // The same shape as GET /orders/:id.
      expect(response.body).toMatchObject({
        id: orderId,
        paymentStatus: 'refund_pending',
        // Still confirmed: the order is cancelled when the money is back.
        status: 'confirmed',
        totalMinor,
        refund: { status: 'pending', amountMinor: totalMinor, completedAt: null },
        availableActions: [],
      });
      expect(JSON.stringify(response.body)).not.toContain('alice@example.test');
      expect((await request(baseUrl).get(`/orders/${orderId}`)).body).toEqual(response.body);

      const stored = await refundOf(orderId);
      expect(stored).toMatchObject({ status: 'pending', amountMinor: totalMinor });
      expect(stored?.requestedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(stored?.requestedAt.getTime()).toBeLessThanOrEqual((await dbNow()).getTime());
      const events = await refundEvents();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ payload: { orderId }, publishedAt: null });
      // Nothing is given back yet: that is the worker's part.
      expect(await stock()).toEqual(RESERVED);
    });

    it.each(['pending', 'expired', 'refund_pending', 'refunded'] as const)(
      'refuses to refund an order that is %s',
      async (paymentStatus) => {
        let orderId: string;
        if (paymentStatus === 'pending') {
          orderId = await place();
        } else if (paymentStatus === 'expired') {
          orderId = await place();
          await setDeadline(orderId, -1_000);
          await worker.get(ExpiryService).expireOrder(orderId);
        } else {
          orderId = await placePayAndRequestRefund();
          if (paymentStatus === 'refunded') await processing.complete(orderId);
        }
        expect((await order(orderId)).paymentStatus).toBe(paymentStatus);
        const refundBefore = await refundOf(orderId);
        const eventsBefore = (await refundEvents()).length;

        const response = await refund(orderId);

        expect(response.status).toBe(409);
        expect(response.body.error).toMatchObject({
          code: 'ORDER_NOT_REFUNDABLE',
          details: { paymentStatus },
        });
        expect((await order(orderId)).paymentStatus).toBe(paymentStatus);
        expect(await refundOf(orderId)).toEqual(refundBefore);
        expect(await refundEvents()).toHaveLength(eventsBefore);
      },
    );

    it.each(['00000000-0000-4000-8000-000000000000', 'not-a-uuid'])(
      'answers 404 ORDER_NOT_FOUND for the id %s',
      async (id) => {
        const response = await refund(id);

        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('ORDER_NOT_FOUND');
      },
    );

    it('accepts one of two refund requests that arrive at the same moment', async () => {
      const orderId = await placeAndPay();

      // The order row is held until both requests are waiting for it inside
      // their transactions: they are certain to race for the same transition.
      const lockOrder = Prisma.sql`SELECT 1 FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
      const responses = await releaseTogether(lockOrder, 2, () =>
        Promise.all([refund(orderId), refund(orderId)]),
      );

      expect(responses.map(({ status }) => status).sort()).toEqual([202, 409]);
      const refused = responses.find(({ status }) => status === 409);
      expect(refused?.body.error.code).toBe('ORDER_NOT_REFUNDABLE');
      expect(await db.refund.count()).toBe(1);
      expect(await refundEvents()).toHaveLength(1);
      expect((await order(orderId)).paymentStatus).toBe('refund_pending');
    });

    it('changes nothing when the event cannot be written', async () => {
      const orderId = await placeAndPay();
      jest.spyOn(app.get(OutboxService), 'add').mockRejectedValue(new Error('disk full'));

      expect((await refund(orderId)).status).toBe(500);

      // One transaction: without its event the refund does not exist either.
      expect((await order(orderId)).paymentStatus).toBe('paid');
      expect(await refundOf(orderId)).toBeNull();

      jest.restoreAllMocks();
      expect((await refund(orderId)).status).toBe(202);
    });

    it('cannot store a second refund for an order: the database forbids it', async () => {
      const orderId = await placePayAndRequestRefund();

      await expect(db.refund.create({ data: { orderId, amountMinor: 1 } })).rejects.toMatchObject({
        code: 'P2002',
      });
    });
  });

  describe('processing', () => {
    it('completes the refund: order refunded and cancelled, stock back, coupon and counters untouched', async () => {
      const orderId = await placePayAndRequestRefund();
      const usedCoupon = await coupon();
      expect(usedCoupon).toMatchObject({ reservedByOrderId: orderId });
      expect(usedCoupon.usedAt).toBeInstanceOf(Date);
      expect(await alice()).toMatchObject({ completedOrdersCount: 1, abandonedOrdersCount: 0 });
      const before = await dbNow();

      await expect(processing.complete(orderId)).resolves.toBe('completed');

      expect(await order(orderId)).toMatchObject({
        paymentStatus: 'refunded',
        status: 'cancelled',
      });
      const completed = await refundOf(orderId);
      expect(completed?.status).toBe('completed');
      expect(completed?.completedAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(completed?.completedAt?.getTime()).toBeLessThanOrEqual((await dbNow()).getTime());
      expect(await stock()).toEqual(RETURNED);
      // Business rules: a refund does not give the coupon back and does not
      // change what the customer has completed or abandoned.
      expect(await coupon()).toEqual(usedCoupon);
      expect(await alice()).toMatchObject({ completedOrdersCount: 1, abandonedOrdersCount: 0 });

      const detail = await request(baseUrl).get(`/orders/${orderId}`);
      expect(detail.body).toMatchObject({
        paymentStatus: 'refunded',
        status: 'cancelled',
        refund: { status: 'completed', completedAt: completed?.completedAt?.toISOString() },
        availableActions: [],
      });
    });

    it('returns the stock once when the job is delivered twice', async () => {
      const orderId = await placePayAndRequestRefund();

      await expect(processing.complete(orderId)).resolves.toBe('completed');
      await expect(processing.complete(orderId)).resolves.toBe('not_pending');

      expect(await stock()).toEqual(RETURNED);
    });

    it('returns the stock once when two workers process the refund at the same moment', async () => {
      const orderId = await placePayAndRequestRefund();
      const secondWorker = await createWorker();
      try {
        // The refund row is held until both workers are waiting for it, so
        // both are inside the transaction when the guard decides.
        const lockRefund = Prisma.sql`SELECT 1 FROM "Refund" WHERE "orderId" = ${orderId} FOR UPDATE`;
        const outcomes = await releaseTogether(lockRefund, 2, () =>
          Promise.all([
            processing.complete(orderId),
            secondWorker.get(RefundProcessingService).complete(orderId),
          ]),
        );

        expect([...outcomes].sort()).toEqual(['completed', 'not_pending']);
      } finally {
        await secondWorker.close();
      }
      expect(await stock()).toEqual(RETURNED);
      expect((await order(orderId)).paymentStatus).toBe('refunded');
    });

    it('changes nothing when a step after the status change fails', async () => {
      const orderId = await placePayAndRequestRefund();
      jest.spyOn(worker.get(StockService), 'release').mockRejectedValueOnce(new Error('deadlock'));

      await expect(processing.complete(orderId)).rejects.toThrow('deadlock');

      // Rolled back as a whole, so the retry of the job starts from the beginning.
      expect((await refundOf(orderId))?.status).toBe('pending');
      expect((await order(orderId)).paymentStatus).toBe('refund_pending');
      expect(await stock()).toEqual(RESERVED);
      await expect(processing.complete(orderId)).resolves.toBe('completed');
      expect(await stock()).toEqual(RETURNED);
    });

    it('does nothing for an order without a refund', async () => {
      const orderId = await placeAndPay();

      await expect(processing.complete(orderId)).resolves.toBe('not_found');

      expect((await order(orderId)).paymentStatus).toBe('paid');
      expect(await stock()).toEqual(RESERVED);
    });

    it('waits for the simulated provider before it completes the refund', async () => {
      const orderId = await placePayAndRequestRefund();
      const slowWorker = await createWorker(false, { REFUND_SIMULATED_DELAY_MS: 300 });
      try {
        const startedAt = performance.now();

        await expect(
          slowWorker
            .get(RefundProcessor)
            .process({ data: { orderId } } as Job<{ orderId: string }>),
        ).resolves.toBe('completed');

        // A few milliseconds of tolerance: timers may fire a touch early.
        expect(performance.now() - startedAt).toBeGreaterThanOrEqual(290);
      } finally {
        await slowWorker.close();
      }
      expect((await order(orderId)).paymentStatus).toBe('refunded');
    });
  });

  it('refunds end to end: request -> outbox -> relay -> refund job', async () => {
    const started = await createWorker(true);
    try {
      const orderId = await placePayAndRequestRefund();

      await waitFor(
        async () => ((await order(orderId)).paymentStatus === 'refunded' ? true : undefined),
        10_000,
        `order ${orderId} to be refunded`,
      );

      expect((await order(orderId)).status).toBe('cancelled');
      expect((await refundOf(orderId))?.status).toBe('completed');
      expect(await stock()).toEqual(RETURNED);
      const job = await waitFor(
        async () => {
          const found = await testQueues()[QUEUE.refund].getJob(`refund-${orderId}`);
          return (await found?.getState()) === 'completed' ? found : undefined;
        },
        5_000,
        'the refund job to complete',
      );
      expect(job.returnvalue).toBe('completed');
      expect(job.opts).toMatchObject({
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
      });
    } finally {
      await started.close();
    }
  });
});
