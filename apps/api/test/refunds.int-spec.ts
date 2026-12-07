import type { AddressInfo } from 'node:net';
import { type INestApplication, Logger } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import type { Job } from 'bullmq';
import request from 'supertest';
import { StockService } from '../src/catalog/stock.service';
import { ENV } from '../src/config/config.module';
import { loadEnv } from '../src/config/env';
import { ExpiryService } from '../src/expiry/expiry.service';
import { MAILER } from '../src/notifications/mailer';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { OutboxService } from '../src/outbox/outbox.service';
import { QUEUE } from '../src/queues/queue-names';
import { RefundProcessingService } from '../src/refunds/refund-processing.service';
import { RefundProcessor } from '../src/refunds/refund.processor';
import { RefundSweep } from '../src/refunds/refund.sweep';
import { createTestApp } from './helpers/app';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { releaseTogether } from './helpers/locks';
import { FakeMailer } from './helpers/mailer';
import { setDeadline, stockOf } from './helpers/orders';
import { insertOverdueOrders } from './helpers/poison';
import { closeQueues, resetQueues, testQueues, waitFor } from './helpers/queues';
import { createTestWorker } from './helpers/worker';

/** Seed stock of the two products every test order contains. */
const OAK_TABLE_STOCK = 12;
const HEADPHONES_STOCK = 30;
/** REFUND_SWEEP_AFTER_SECONDS of the test environment (test/helpers/test-env.ts). */
const SWEEP_AFTER_SECONDS = 120;

describe('refunds', () => {
  let app: INestApplication;
  let baseUrl: string;
  /** Built, not started: tests call the services by hand. */
  let worker: TestingModule;
  let processing: RefundProcessingService;
  let sweep: RefundSweep;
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
    sweep = worker.get(RefundSweep);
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
  /**
   * 2 oak tables and 3 headphones for Alice. The first order of a test holds
   * her single-use furniture coupon; pass `coupon: false` for further orders.
   */
  const place = async ({ coupon = true } = {}): Promise<string> => {
    const response = await request(baseUrl)
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({
        email: 'alice@example.test',
        items: [
          { productId: 'prod_oak_table', quantity: 2 },
          { productId: 'prod_headphones', quantity: 3 },
        ],
        ...(coupon ? { couponCode: 'SOFA20' } : {}),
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
  const placeAndPay = async (options?: { coupon?: boolean }): Promise<string> => {
    const orderId = await place(options);
    await pay(orderId);
    return orderId;
  };
  /** Sends the request now (a supertest request is only sent once it is awaited). */
  const refund = (orderId: string): Promise<request.Response> =>
    request(baseUrl)
      .post(`/orders/${orderId}/refund`)
      .then((response) => response);
  const placePayAndRequestRefund = async (options?: { coupon?: boolean }): Promise<string> => {
    const orderId = await placeAndPay(options);
    expect((await refund(orderId)).status).toBe(202);
    return orderId;
  };
  /**
   * Makes the refund of the order look as if it was requested that long ago,
   * measured on the database clock: time is moved in the data, never waited out.
   */
  const ageRefund = async (orderId: string, seconds: number): Promise<void> => {
    const updated = await db.$executeRaw`
      UPDATE "Refund" SET "requestedAt" = now() - ${seconds}::int * interval '1 second'
      WHERE "orderId" = ${orderId}`;
    if (updated !== 1) throw new Error(`Order ${orderId} has no refund`);
  };
  /** A refund that has been pending for far longer than the sweep allows. */
  const placeStaleRefund = async (seconds = SWEEP_AFTER_SECONDS * 2, coupon = true) => {
    const orderId = await placePayAndRequestRefund({ coupon });
    await ageRefund(orderId, seconds);
    return orderId;
  };
  const refundJob = (orderId: string) => testQueues()[QUEUE.refund].getJob(`refund-${orderId}`);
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
        // A repeat (a retry after a 503, a double click) is told what happened.
        if (paymentStatus === 'refund_pending' || paymentStatus === 'refunded') {
          expect(response.body.error.message).toBe('A refund was already requested for this order');
        }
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

  /** The safety net for a refund whose job never completes it. */
  describe('sweep', () => {
    const reserved = (orders: number) => ({
      table: OAK_TABLE_STOCK - 2 * orders,
      headphones: HEADPHONES_STOCK - 3 * orders,
    });

    it('completes a refund whose job was lost after the relay had published it', async () => {
      const orderId = await placePayAndRequestRefund();
      await expect(worker.get(OutboxRelayService).tick()).resolves.toBeGreaterThanOrEqual(1);
      expect(await refundJob(orderId)).toBeDefined();
      // Redis is wiped. The outbox row is published, so the relay is done
      // with it: from here on nothing but the sweep knows about the refund.
      await resetQueues();
      await ageRefund(orderId, SWEEP_AFTER_SECONDS + 1);

      await expect(sweep.sweep()).resolves.toEqual({ selected: 1, completed: 1 });

      expect(await order(orderId)).toMatchObject({
        paymentStatus: 'refunded',
        status: 'cancelled',
      });
      expect((await refundOf(orderId))?.status).toBe('completed');
      expect(await stock()).toEqual(RETURNED);
      // Nothing is left for the next sweep, and the stock is not returned again.
      await expect(sweep.sweep()).resolves.toEqual({ selected: 0, completed: 0 });
      expect(await stock()).toEqual(RETURNED);
    });

    it('leaves a pending refund alone until it is old enough', async () => {
      // One just requested, one a little younger than the threshold: both are
      // still the job's to complete.
      const fresh = await placePayAndRequestRefund();
      const young = await placeStaleRefund(SWEEP_AFTER_SECONDS - 30, false);

      await expect(sweep.sweep()).resolves.toEqual({ selected: 0, completed: 0 });

      for (const orderId of [fresh, young]) {
        expect((await order(orderId)).paymentStatus).toBe('refund_pending');
        expect((await refundOf(orderId))?.status).toBe('pending');
      }
      expect(await stock()).toEqual(reserved(2));
    });

    it('returns the stock once when two sweeps go for the same refund at the same moment', async () => {
      const orderId = await placeStaleRefund();
      const secondWorker = await createWorker();
      try {
        // Selecting takes no lock, so both sweeps find the refund. Its row is
        // held until both are waiting for it inside `complete`.
        const lockRefund = Prisma.sql`SELECT 1 FROM "Refund" WHERE "orderId" = ${orderId} FOR UPDATE`;
        const results = await releaseTogether(lockRefund, 2, () =>
          Promise.all([sweep.sweep(), secondWorker.get(RefundSweep).sweep()]),
        );

        expect(results.map(({ selected }) => selected)).toEqual([1, 1]);
        expect(results[0].completed + results[1].completed).toBe(1);
      } finally {
        await secondWorker.close();
      }
      expect((await order(orderId)).paymentStatus).toBe('refunded');
      expect(await stock()).toEqual(RETURNED);
    });

    it('takes the longest pending refunds first, up to its batch size', async () => {
      const recent = await placeStaleRefund(SWEEP_AFTER_SECONDS + 10);
      const oldest = await placeStaleRefund(SWEEP_AFTER_SECONDS + 600, false);
      const older = await placeStaleRefund(SWEEP_AFTER_SECONDS + 300, false);

      await expect(sweep.sweep(2)).resolves.toEqual({ selected: 2, completed: 2 });

      expect((await order(oldest)).paymentStatus).toBe('refunded');
      expect((await order(older)).paymentStatus).toBe('refunded');
      expect((await order(recent)).paymentStatus).toBe('refund_pending');
    });

    it('carries on and reports it when one refund cannot be completed', async () => {
      const broken = await placeStaleRefund(SWEEP_AFTER_SECONDS + 600);
      const healthy = await placeStaleRefund(SWEEP_AFTER_SECONDS + 10, false);
      // The state `complete` refuses to paper over: a pending refund on an
      // order that is not `refund_pending`.
      await db.order.update({ where: { id: broken }, data: { paymentStatus: 'paid' } });
      const logged = jest.spyOn(Logger.prototype, 'error');

      await expect(sweep.sweep()).resolves.toEqual({ selected: 2, completed: 1 });

      expect((await refundOf(broken))?.status).toBe('pending');
      expect((await order(healthy)).paymentStatus).toBe('refunded');
      expect(await stock()).toEqual(reserved(1));
      expect(
        logged.mock.calls.some(([message]) => String(message).includes(`order ${broken}`)),
      ).toBe(true);
    });

    it('drains a backlog batch after batch, without spinning when a batch makes no progress', async () => {
      for (let index = 0; index < 3; index++) await placeStaleRefund(undefined, index === 0);

      await sweep.drain(2);

      expect(await db.refund.count({ where: { status: 'pending' } })).toBe(0);
      expect(await stock()).toEqual(RETURNED);

      for (let index = 0; index < 3; index++) await placeStaleRefund(undefined, false);
      const complete = jest.spyOn(processing, 'complete').mockRejectedValue(new Error('deadlock'));

      await sweep.drain(2);

      // Each failing refund is tried once in this poll; the next poll tries again.
      expect(complete).toHaveBeenCalledTimes(3);
    });

    it('steps over a full batch of older refunds that keep failing to reach a newer one', async () => {
      const poison = new Set(
        await insertOverdueOrders(100, SWEEP_AFTER_SECONDS * 10, { withRefund: true }),
      );
      const healthy = await placeStaleRefund();
      const realComplete = processing.complete.bind(processing);
      jest
        .spyOn(processing, 'complete')
        .mockImplementation((orderId) =>
          poison.has(orderId) ? Promise.reject(new Error('always fails')) : realComplete(orderId),
        );

      await sweep.drain();

      expect((await order(healthy)).paymentStatus).toBe('refunded');
    });

    it('stops between batches on shutdown instead of draining the whole backlog', async () => {
      for (let index = 0; index < 5; index++) await placeStaleRefund(undefined, index === 0);
      const stopping = await createWorker();
      const stoppingSweep = stopping.get(RefundSweep);
      const service = stopping.get(RefundProcessingService);
      const realComplete = service.complete.bind(service);
      let firstBatchStarted!: () => void;
      const batchRunning = new Promise<void>((resolve) => (firstBatchStarted = resolve));
      let letBatchFinish!: () => void;
      const gate = new Promise<void>((resolve) => (letBatchFinish = resolve));
      jest.spyOn(service, 'complete').mockImplementation(async (orderId) => {
        firstBatchStarted();
        await gate;
        return realComplete(orderId);
      });
      const draining = stoppingSweep.drain(2);
      await batchRunning;
      // The batch is held until the sweep has been told to stop. The hook then
      // waits for this hand-started drain as the loop does for its own run.
      const realDestroy = stoppingSweep.onModuleDestroy.bind(stoppingSweep);
      jest.spyOn(stoppingSweep, 'onModuleDestroy').mockImplementation(async () => {
        await realDestroy();
        letBatchFinish();
        await draining;
      });

      await stopping.close();

      // The batch of 2 in flight was finished; 3 refunds wait for the next worker.
      expect(await db.refund.count({ where: { status: 'pending' } })).toBe(3);
    });

    describe('started worker', () => {
      it('logs a refund job that used up its attempts; the sweep then completes the refund', async () => {
        const orderId = await placePayAndRequestRefund();
        // The job the relay would add, with a single attempt so that it is
        // exhausted at once. The relay's own publish of the event is then a
        // duplicate of this job id and adds nothing.
        await testQueues()[QUEUE.refund].add(
          'process-refund',
          { orderId },
          { jobId: `refund-${orderId}`, attempts: 1 },
        );
        const started = await createWorker(true);
        try {
          jest
            .spyOn(started.get(RefundProcessingService), 'complete')
            .mockRejectedValueOnce(new Error('database is gone'));
          const logged = jest.spyOn(Logger.prototype, 'error');

          await waitFor(
            async () =>
              logged.mock.calls.some(([message]) =>
                /Refund job refund-.*attempt 1 of 1.*database is gone/.test(String(message)),
              )
                ? true
                : undefined,
            5_000,
            'the failed refund job to be logged',
          );
          // The failed job keeps its id, so nothing in Redis will run again.
          await waitFor(
            async () =>
              (await (await refundJob(orderId))?.getState()) === 'failed' ? true : undefined,
            5_000,
            'the refund job to be in the failed list',
          );
          expect((await order(orderId)).paymentStatus).toBe('refund_pending');

          await ageRefund(orderId, SWEEP_AFTER_SECONDS + 1);
          await expect(started.get(RefundSweep).sweep()).resolves.toEqual({
            selected: 1,
            completed: 1,
          });

          expect((await order(orderId)).paymentStatus).toBe('refunded');
          expect(await stock()).toEqual(RETURNED);
        } finally {
          await started.close();
        }
      });

      it('sweeps by itself: a refund whose event and job were lost is completed with no further call', async () => {
        const orderId = await placeStaleRefund();
        await db.outboxEvent.deleteMany();
        const started = await createWorker(true, { REFUND_SWEEP_SECONDS: 1 });
        try {
          await waitFor(
            async () => ((await order(orderId)).paymentStatus === 'refunded' ? true : undefined),
            10_000,
            `order ${orderId} to be refunded`,
          );

          expect(await refundJob(orderId)).toBeUndefined();
          expect(await stock()).toEqual(RETURNED);
        } finally {
          await started.close();
        }
      });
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
