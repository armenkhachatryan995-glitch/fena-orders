import { type INestApplication, Logger } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { DelayedError, type Job } from 'bullmq';
import request from 'supertest';
import { ENV } from '../src/config/config.module';
import { loadEnv } from '../src/config/env';
import { ExpiryProcessor } from '../src/expiry/expiry.processor';
import { ExpiryService } from '../src/expiry/expiry.service';
import { ExpirySweep } from '../src/expiry/expiry.sweep';
import { PrismaService } from '../src/prisma/prisma.service';
import { QUEUE } from '../src/queues/queue-names';
import { createTestApp } from './helpers/app';
import { restoreAppClock, shiftAppClock } from './helpers/clock';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { releaseTogether } from './helpers/locks';
import { setDeadline, stockOf } from './helpers/orders';
import { insertOverdueOrders } from './helpers/poison';
import {
  closeQueues,
  redisConnectionCount,
  resetQueues,
  testQueues,
  waitFor,
} from './helpers/queues';
import { trackTimers } from './helpers/timers';
import { createTestWorker } from './helpers/worker';

/** Seed stock of the two products every test order contains. */
const OAK_TABLE_STOCK = 12;
const HEADPHONES_STOCK = 30;

/**
 * Time is driven by moving `expiresAt` in the database, never by waiting out
 * a real payment window. The worker of the outer block is built but not
 * started; the "started worker" block boots real ones.
 */
describe('order expiry', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let expiry: ExpiryService;
  let sweep: ExpirySweep;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
    worker = await createTestWorker();
    expiry = worker.get(ExpiryService);
    sweep = worker.get(ExpirySweep);
  });

  beforeEach(async () => {
    await resetDb();
    await resetQueues();
  });

  afterEach(() => {
    restoreAppClock();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
    await closeQueues();
    await closeDb();
  });

  const newKey = () => `expiry-test-key-${++keyCounter}`;
  /**
   * 2 oak tables and 3 headphones for Alice. The first order of a test holds
   * her single-use furniture coupon; pass `coupon: false` for further orders.
   */
  const place = async (target: INestApplication = app, { coupon = true } = {}): Promise<string> => {
    const response = await request(target.getHttpServer())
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
  const placeOverdue = async (millisecondsAgo = 1_000, coupon = true): Promise<string> => {
    const orderId = await place(app, { coupon });
    await setDeadline(orderId, -millisecondsAgo);
    return orderId;
  };
  const pay = async (orderId: string): Promise<void> => {
    const response = await request(app.getHttpServer())
      .post(`/orders/${orderId}/payments`)
      .set('Idempotency-Key', newKey())
      .send({ outcome: 'succeed' });
    expect(response.status).toBe(201);
  };
  const order = (id: string) => db.order.findUniqueOrThrow({ where: { id } });
  const alice = () => db.customer.findUniqueOrThrow({ where: { id: 'cus_alice' } });
  const coupon = () =>
    db.discountCoupon.findFirstOrThrow({ where: { customerId: 'cus_alice', code: 'SOFA20' } });
  const reserved = (orders: number) => ({
    table: OAK_TABLE_STOCK - 2 * orders,
    headphones: HEADPHONES_STOCK - 3 * orders,
  });
  const stock = async () => ({
    table: await stockOf('prod_oak_table'),
    headphones: await stockOf('prod_headphones'),
  });

  describe('expireOrder', () => {
    it('expires an overdue pending order and gives back stock and coupon', async () => {
      const orderId = await placeOverdue();
      expect(await stock()).toEqual(reserved(1));
      expect((await coupon()).reservedByOrderId).toBe(orderId);

      await expect(expiry.expireOrder(orderId)).resolves.toEqual({ outcome: 'expired' });

      expect(await order(orderId)).toMatchObject({
        paymentStatus: 'expired',
        status: 'cancelled',
        paidAt: null,
      });
      expect(await stock()).toEqual(reserved(0));
      expect(await coupon()).toMatchObject({ reservedByOrderId: null, usedAt: null });
      expect(await alice()).toMatchObject({ abandonedOrdersCount: 1, completedOrdersCount: 0 });
    });

    it('frees the coupon for the next order of the customer', async () => {
      const orderId = await placeOverdue();
      await expiry.expireOrder(orderId);

      const nextOrderId = await place();

      expect((await coupon()).reservedByOrderId).toBe(nextOrderId);
    });

    it('does nothing the second time', async () => {
      const orderId = await placeOverdue();

      await expect(expiry.expireOrder(orderId)).resolves.toEqual({ outcome: 'expired' });
      await expect(expiry.expireOrder(orderId)).resolves.toEqual({ outcome: 'not_pending' });

      expect(await stock()).toEqual(reserved(0));
      expect((await alice()).abandonedOrdersCount).toBe(1);
    });

    it('does nothing to a paid order, even after its deadline', async () => {
      const orderId = await place();
      await pay(orderId);
      await setDeadline(orderId, -1_000);

      await expect(expiry.expireOrder(orderId)).resolves.toEqual({ outcome: 'not_pending' });

      expect(await order(orderId)).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
      expect(await stock()).toEqual(reserved(1));
      expect((await coupon()).reservedByOrderId).toBe(orderId);
      expect(await alice()).toMatchObject({ abandonedOrdersCount: 0, completedOrdersCount: 1 });
    });

    it('does nothing to a pending order that is not due yet', async () => {
      const orderId = await place();

      const result = await expiry.expireOrder(orderId);

      // Not due, and how long until it is: the full window, on the database clock.
      expect(result).toEqual({ outcome: 'not_due', remainingMs: expect.any(Number) });
      const { remainingMs } = result as { remainingMs: number };
      expect(remainingMs).toBeGreaterThan(590_000);
      expect(remainingMs).toBeLessThanOrEqual(600_000);

      expect(await order(orderId)).toMatchObject({ paymentStatus: 'pending', status: 'open' });
      expect(await stock()).toEqual(reserved(1));
      expect((await coupon()).reservedByOrderId).toBe(orderId);
      expect((await alice()).abandonedOrdersCount).toBe(0);
    });

    it('reports an order that does not exist', async () => {
      await expect(expiry.expireOrder('00000000-0000-4000-8000-000000000000')).resolves.toEqual({
        outcome: 'not_found',
      });
    });

    it('changes nothing when a step after the status change fails', async () => {
      const orderId = await placeOverdue();
      // Make the last step of the transaction (the customer counter) fail.
      await db.$executeRaw`ALTER TABLE "Customer" ADD CONSTRAINT "no_abandoned" CHECK ("abandonedOrdersCount" = 0) NOT VALID`;
      try {
        await expect(expiry.expireOrder(orderId)).rejects.toThrow();
      } finally {
        await db.$executeRaw`ALTER TABLE "Customer" DROP CONSTRAINT "no_abandoned"`;
      }

      // Rolled back as a whole: still pending, stock and coupon still held.
      expect(await order(orderId)).toMatchObject({ paymentStatus: 'pending', status: 'open' });
      expect(await stock()).toEqual(reserved(1));
      expect((await coupon()).reservedByOrderId).toBe(orderId);
      // And it can still expire once the fault is gone.
      await expect(expiry.expireOrder(orderId)).resolves.toEqual({ outcome: 'expired' });
    });
  });

  describe('expiry job', () => {
    const jobFor = (orderId: string) => ({ data: { orderId } }) as Job<{ orderId: string }>;

    it('expires the order when the job fires after the deadline', async () => {
      const orderId = await placeOverdue();

      await expect(worker.get(ExpiryProcessor).process(jobFor(orderId))).resolves.toBe('expired');

      expect((await order(orderId)).paymentStatus).toBe('expired');
    });

    it('puts itself back to sleep for the time left when it fires before the deadline', async () => {
      const orderId = await place();
      await setDeadline(orderId, 60_000);
      const moveToDelayed = jest.fn().mockResolvedValue(undefined);
      const job = { data: { orderId }, moveToDelayed } as unknown as Job<{ orderId: string }>;
      // An hour of skew must not matter: the time left is a duration measured
      // on the database clock, added to this process's own "now".
      shiftAppClock(3_600_000);

      // DelayedError tells BullMQ the job was moved, not finished and not failed.
      await expect(worker.get(ExpiryProcessor).process(job, 'lock-token')).rejects.toBeInstanceOf(
        DelayedError,
      );

      expect(moveToDelayed).toHaveBeenCalledTimes(1);
      const [wakeAt, token] = moveToDelayed.mock.calls[0] as [number, string];
      expect(token).toBe('lock-token');
      expect(wakeAt - Date.now()).toBeGreaterThan(50_000);
      expect(wakeAt - Date.now()).toBeLessThanOrEqual(61_000);
      expect((await order(orderId)).paymentStatus).toBe('pending');
    });

    it('succeeds without doing anything when the order was paid', async () => {
      const orderId = await place();
      await pay(orderId);

      await expect(worker.get(ExpiryProcessor).process(jobFor(orderId))).resolves.toBe(
        'not_pending',
      );
    });
  });

  describe('sweep', () => {
    it('expires every overdue pending order and nothing else', async () => {
      const overdue = [
        await placeOverdue(1_000, false),
        await placeOverdue(1_000, false),
        await placeOverdue(1_000, false),
      ];
      const notDue = await place(app, { coupon: false });
      const paid = await place(app, { coupon: false });
      await pay(paid);
      await setDeadline(paid, -1_000);

      await expect(sweep.sweep()).resolves.toEqual({ selected: 3, expired: 3 });

      for (const orderId of overdue) {
        expect((await order(orderId)).paymentStatus).toBe('expired');
      }
      expect((await order(notDue)).paymentStatus).toBe('pending');
      expect((await order(paid)).paymentStatus).toBe('paid');
      expect(await stock()).toEqual(reserved(2));
      expect((await alice()).abandonedOrdersCount).toBe(3);
    });

    it('expires each order once when two sweeps go for the same orders at the same moment', async () => {
      const oldest = await placeOverdue(60_000, false);
      const overdue = [oldest, await placeOverdue(1_000, false), await placeOverdue(1_000, false)];
      const secondWorker = await createTestWorker();
      try {
        // Both sweeps select the same three orders and start with the oldest.
        // Its row is held until both are waiting for it, so they are certain
        // to be inside `expireOrder` for the same order at the same time.
        const lockOldest = Prisma.sql`SELECT 1 FROM "Order" WHERE "id" = ${oldest} FOR UPDATE`;
        const results = await releaseTogether(lockOldest, 2, () =>
          Promise.all([sweep.sweep(), secondWorker.get(ExpirySweep).sweep()]),
        );

        expect(results.map(({ selected }) => selected)).toEqual([3, 3]);
        expect(results[0].expired + results[1].expired).toBe(3);
      } finally {
        await secondWorker.close();
      }
      for (const orderId of overdue) {
        expect((await order(orderId)).paymentStatus).toBe('expired');
      }
      expect(await stock()).toEqual(reserved(0));
      expect((await alice()).abandonedOrdersCount).toBe(3);
    });

    it('keeps draining when another sweeper expired part of a full batch', async () => {
      for (let index = 0; index < 5; index++) await placeOverdue(1_000, false);
      const realExpire = expiry.expireOrder.bind(expiry);
      // What losing an order to another sweeper looks like from here: it is
      // expired, but not by this call.
      jest.spyOn(expiry, 'expireOrder').mockImplementationOnce(async (orderId) => {
        await realExpire(orderId);
        return { outcome: 'not_pending' };
      });

      await sweep.drain(2);

      // The first batch was full (2 selected) although this sweeper expired
      // only 1 of it: the backlog is not drained yet, so it went on.
      expect(await db.order.count({ where: { paymentStatus: 'pending' } })).toBe(0);
      expect((await alice()).abandonedOrdersCount).toBe(5);
    });

    it('does not spin on orders that cannot be expired: each is tried once per poll', async () => {
      for (let index = 0; index < 3; index++) await placeOverdue(1_000, false);
      const expire = jest.spyOn(expiry, 'expireOrder').mockRejectedValue(new Error('deadlock'));

      await sweep.drain(2);

      expect(expire).toHaveBeenCalledTimes(3);
      expect(new Set(expire.mock.calls.map(([orderId]) => orderId)).size).toBe(3);
    });

    it('steps over a full batch of older orders that keep failing to reach a newer one', async () => {
      const poison = new Set(await insertOverdueOrders(100, 3_600));
      const healthy = await placeOverdue(1_000, false);
      const realExpire = expiry.expireOrder.bind(expiry);
      jest
        .spyOn(expiry, 'expireOrder')
        .mockImplementation((orderId) =>
          poison.has(orderId) ? Promise.reject(new Error('always fails')) : realExpire(orderId),
        );

      await sweep.drain();

      expect((await order(healthy)).paymentStatus).toBe('expired');
    });

    it('stops between batches on shutdown instead of draining the whole backlog', async () => {
      for (let index = 0; index < 5; index++) await placeOverdue(1_000, false);
      const stopping = await createTestWorker();
      const stoppingSweep = stopping.get(ExpirySweep);
      const service = stopping.get(ExpiryService);
      const realExpire = service.expireOrder.bind(service);
      let firstBatchStarted!: () => void;
      const batchRunning = new Promise<void>((resolve) => (firstBatchStarted = resolve));
      let letBatchFinish!: () => void;
      const gate = new Promise<void>((resolve) => (letBatchFinish = resolve));
      jest.spyOn(service, 'expireOrder').mockImplementation(async (orderId) => {
        firstBatchStarted();
        await gate;
        return realExpire(orderId);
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

      // The batch of 2 in flight was finished; 3 orders wait for the next worker.
      expect(await db.order.count({ where: { paymentStatus: 'pending' } })).toBe(3);
    });

    it('takes the longest overdue orders first, up to its batch size', async () => {
      const recent = await placeOverdue(1_000, false);
      const oldest = await placeOverdue(60_000, false);
      const older = await placeOverdue(30_000, false);

      await expect(sweep.sweep(2)).resolves.toEqual({ selected: 2, expired: 2 });

      expect((await order(oldest)).paymentStatus).toBe('expired');
      expect((await order(older)).paymentStatus).toBe('expired');
      expect((await order(recent)).paymentStatus).toBe('pending');
    });

    it('carries on when one order cannot be expired', async () => {
      const failing = await placeOverdue(60_000, false);
      const healthy = await placeOverdue(1_000, false);
      const realExpire = expiry.expireOrder.bind(expiry);
      jest
        .spyOn(expiry, 'expireOrder')
        .mockImplementation((orderId) =>
          orderId === failing ? Promise.reject(new Error('deadlock')) : realExpire(orderId),
        );

      await expect(sweep.sweep()).resolves.toEqual({ selected: 2, expired: 1 });

      expect((await order(failing)).paymentStatus).toBe('pending');
      expect((await order(healthy)).paymentStatus).toBe('expired');
    });
  });

  describe('started worker', () => {
    const withEnv = (overrides: Partial<ReturnType<typeof loadEnv>>) => ({
      ...loadEnv(),
      ...overrides,
    });
    const expiryJob = (orderId: string) =>
      testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`);
    const waitForStatus = (orderId: string, status: string, timeoutMs: number) =>
      waitFor(
        async () => ((await order(orderId)).paymentStatus === status ? true : undefined),
        timeoutMs,
        `order ${orderId} to become ${status}`,
      );

    it('expires an unpaid order end to end with no further API call', async () => {
      const shortApp = await createTestApp((builder) =>
        builder.overrideProvider(ENV).useValue(withEnv({ ORDER_EXPIRY_SECONDS: 2 })),
      );
      const started = await createTestWorker({ start: true });
      try {
        const orderId = await place(shortApp);
        expect(await stock()).toEqual(reserved(1));

        // API wrote an outbox row -> relay -> delayed job -> expiry processor.
        await waitForStatus(orderId, 'expired', 15_000);

        expect((await order(orderId)).status).toBe('cancelled');
        expect(await stock()).toEqual(reserved(0));
        expect(await coupon()).toMatchObject({ reservedByOrderId: null, usedAt: null });
        expect((await alice()).abandonedOrdersCount).toBe(1);
        await waitFor(
          async () =>
            (await (await expiryJob(orderId))?.getState()) === 'completed' ? true : undefined,
          5_000,
          'the expiry job to complete',
        );
      } finally {
        await started.close();
        await shortApp.close();
      }
    });

    it('re-delays a job that fired early instead of spending its retries', async () => {
      const orderId = await place();
      await setDeadline(orderId, 2_500);
      // The relay takes the delay from the event, so this job fires at once,
      // 2.5 s before the database agrees that the order is due. Everything
      // else is the production route: its job id, attempts and backoff.
      await db.outboxEvent.updateMany({
        where: { type: 'order.created' },
        data: { payload: { orderId, expiresAt: (await dbNow()).toISOString() } },
      });
      const started = await createTestWorker({ start: true });
      try {
        await waitForStatus(orderId, 'expired', 10_000);

        const job = await waitFor(
          async () => {
            const found = await expiryJob(orderId);
            return (await found?.getState()) === 'completed' ? found : undefined;
          },
          5_000,
          'the early job to complete',
        );
        expect(job.opts).toMatchObject({
          attempts: 5,
          backoff: { type: 'exponential', delay: 1_000 },
        });
        // Waiting for the deadline cost no attempt: this is the first one.
        expect(job.attemptsMade).toBe(1);
        expect(job.returnvalue).toBe('expired');
        expect((await alice()).abandonedOrdersCount).toBe(1);
      } finally {
        await started.close();
      }
    });

    it('logs an expiry job that fails', async () => {
      const orderId = await placeOverdue();
      const started = await createTestWorker({ start: true });
      try {
        jest
          .spyOn(started.get(ExpiryService), 'expireOrder')
          .mockRejectedValue(new Error('database is gone'));
        const logged = jest.spyOn(Logger.prototype, 'error');
        await testQueues()[QUEUE.orderExpiry].add(
          'expire-order',
          { orderId },
          { jobId: `failing-${orderId}`, attempts: 1 },
        );

        await waitFor(
          async () =>
            logged.mock.calls.some(([message]) =>
              /failing-.*attempt 1 of 1.*database is gone/.test(String(message)),
            )
              ? true
              : undefined,
          5_000,
          'the failed job to be logged',
        );
      } finally {
        await started.close();
      }
    });

    it('sweeps up an order whose outbox row and job were lost', async () => {
      const orderId = await placeOverdue();
      await db.outboxEvent.deleteMany();
      const started = await createTestWorker({
        start: true,
        customize: (builder) =>
          builder.overrideProvider(ENV).useValue(withEnv({ EXPIRY_SWEEP_SECONDS: 1 })),
      });
      try {
        await waitForStatus(orderId, 'expired', 10_000);

        expect(await expiryJob(orderId)).toBeUndefined();
        expect(await stock()).toEqual(reserved(0));
        expect((await alice()).abandonedOrdersCount).toBe(1);
      } finally {
        await started.close();
      }
    });

    it('leaves nothing running when it stops right after starting', async () => {
      // Whatever would keep the process alive after SIGTERM: Redis
      // connections and timers that the worker created.
      const redisConnectionsBefore = await redisConnectionCount();
      const timers = trackTimers();
      try {
        const started = await createTestWorker({ start: true });
        await started.close(); // the job worker is still connecting

        await waitFor(
          async () => (timers.alive() === 0 ? true : undefined),
          5_000,
          'every timer of the stopped worker to end',
        );
        await waitFor(
          async () =>
            (await redisConnectionCount()) === redisConnectionsBefore ? true : undefined,
          5_000,
          'every Redis connection of the stopped worker to close',
        );
      } finally {
        timers.stop();
      }
    });

    it('lets the expiry job in flight finish when the worker shuts down', async () => {
      const orderId = await placeOverdue();
      const started = await createTestWorker({ start: true });
      let closed = false;
      try {
        const events: string[] = [];
        const prisma = started.get(PrismaService);
        const realDisconnect = prisma.$disconnect.bind(prisma);
        jest.spyOn(prisma, '$disconnect').mockImplementation(async () => {
          events.push('database disconnected');
          await realDisconnect();
        });
        const service = started.get(ExpiryService);
        const realExpire = service.expireOrder.bind(service);
        let jobStarted!: () => void;
        const running = new Promise<void>((resolve) => (jobStarted = resolve));
        jest.spyOn(service, 'expireOrder').mockImplementation(async (id) => {
          jobStarted();
          await new Promise((resolve) => setTimeout(resolve, 500)); // a slow job
          const outcome = await realExpire(id);
          events.push('job finished');
          return outcome;
        });
        await testQueues()[QUEUE.orderExpiry].add(
          'expire-order',
          { orderId },
          { jobId: `slow-${orderId}` },
        );
        await running;

        await started.close(); // SIGTERM arrives while the job is running
        closed = true;

        // The worker stopped taking jobs and finished this one before the
        // database connection went away.
        expect(events).toEqual(['job finished', 'database disconnected']);
        expect((await order(orderId)).paymentStatus).toBe('expired');
        const job = await testQueues()[QUEUE.orderExpiry].getJob(`slow-${orderId}`);
        expect(await job?.getState()).toBe('completed');
      } finally {
        if (!closed) await started.close();
      }
    });
  });
});
