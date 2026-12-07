import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { ENV } from '../src/config/config.module';
import { loadEnv } from '../src/config/env';
import { MAILER } from '../src/notifications/mailer';
import { NotificationsService } from '../src/notifications/notifications.service';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { QUEUE } from '../src/queues/queue-names';
import { createTestApp } from './helpers/app';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { FakeMailer } from './helpers/mailer';
import { TEST_ENV } from './helpers/test-env';
import {
  closeQueues,
  redisConnectionCount,
  resetQueues,
  testQueues,
  waitFor,
} from './helpers/queues';
import { createTestWorker } from './helpers/worker';

const UNKNOWN_ORDER = '00000000-0000-4000-8000-000000000000';
/** Far above the timeouts the system tools use for Redis, far below "hangs". */
const BOUND_MS = 8_000;

/** Fails instead of hanging the whole run when `work` never settles. */
function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not settle within ${BOUND_MS} ms`)),
      BOUND_MS,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

describe('system demo tools', () => {
  let keyCounter = 0;
  let mailer: FakeMailer;

  beforeEach(async () => {
    await resetDb();
    await resetQueues();
    mailer = new FakeMailer();
  });

  afterAll(async () => {
    await closeQueues();
    await closeDb();
  });

  const newKey = () => `system-test-key-${++keyCounter}`;
  const placeAndPay = async (app: INestApplication): Promise<string> => {
    const placed = await request(app.getHttpServer())
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({ email: 'alice@example.test', items: [{ productId: 'prod_oak_table', quantity: 1 }] });
    expect(placed.status).toBe(201);
    const paid = await request(app.getHttpServer())
      .post(`/orders/${placed.body.id}/payments`)
      .set('Idempotency-Key', newKey())
      .send({ outcome: 'succeed' });
    expect(paid.status).toBe(201);
    return placed.body.id as string;
  };
  const notification = (orderId: string) =>
    db.emailNotification.findFirstOrThrow({ where: { orderId } });
  const waitForEmail = (orderId: string, status: string) =>
    waitFor(
      async () => ((await notification(orderId)).status === status ? true : undefined),
      10_000,
      `the email of order ${orderId} to become ${status}`,
    );
  const createWorker = (start = false) =>
    createTestWorker({
      start,
      customize: (builder) => builder.overrideProvider(MAILER).useValue(mailer),
    });
  /** Every `/system` route, as a request against `app`. */
  const systemRoutes = (app: INestApplication) => [
    request(app.getHttpServer()).get('/system/overview'),
    request(app.getHttpServer()).put('/system/email-failure').send({ enabled: true }),
    request(app.getHttpServer()).post(`/system/emails/${UNKNOWN_ORDER}/retry`),
  ];

  describe('when ENABLE_SYSTEM_TOOLS is off', () => {
    let app: INestApplication;
    let redisConnectionsBefore: number;

    beforeAll(async () => {
      // `resetQueues` connects the test's own queue handles; they are the baseline.
      await resetQueues();
      redisConnectionsBefore = await redisConnectionCount();
      app = await createTestApp();
    });

    afterAll(async () => {
      await app.close();
    });

    it('answers 404 on every system route and changes nothing', async () => {
      for (const call of systemRoutes(app)) {
        const response = await call;

        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe('NOT_FOUND');
      }
      expect(await db.systemSetting.count()).toBe(0);
    });

    it('has no queue and no connection to Redis in the API process', async () => {
      for (const name of Object.values(QUEUE)) {
        expect(() => app.get(getQueueToken(name), { strict: false })).toThrow();
      }
      // The API works: an order is placed and paid without Redis.
      await placeAndPay(app);

      expect(await redisConnectionCount()).toBe(redisConnectionsBefore);
    });
  });

  describe('when Redis is down', () => {
    it('still answers: the overview marks Redis unavailable, a retry is refused, shutdown works', async () => {
      // Nothing listens on port 1: a real ioredis connection that keeps retrying.
      const offline = await createTestApp(
        (builder) =>
          builder
            .overrideProvider(ENV)
            .useValue({ ...loadEnv(), REDIS_URL: 'redis://127.0.0.1:1' }),
        { systemTools: true },
      );
      let closed = false;
      try {
        const orderId = await placeAndPay(offline);
        await db.emailNotification.updateMany({
          where: { orderId },
          data: { status: 'failed', attempts: 3, lastError: 'SMTP connection refused' },
        });

        const response = await within(
          request(offline.getHttpServer())
            .get('/system/overview')
            .then((result) => result),
          'the overview',
        );

        expect(response.status).toBe(200);
        expect(response.body.queues).toEqual({ redis: 'unavailable', queues: [] });
        // Everything that comes from the database is still there.
        expect(response.body.outbox.unpublished).toBe(2);
        expect(response.body.emails).toHaveLength(1);

        const retried = await within(
          request(offline.getHttpServer())
            .post(`/system/emails/${orderId}/retry`)
            .then((result) => result),
          'the retry',
        );

        expect(retried.status).toBe(503);
        expect(retried.body.error.code).toBe('SERVICE_BUSY');
        // Nothing was queued, so the email must not look as if it were on its way.
        expect((await notification(orderId)).status).toBe('failed');

        await within(offline.close(), 'the shutdown');
        closed = true;
      } finally {
        if (!closed) void offline.close();
      }
    });
  });

  describe('when ENABLE_SYSTEM_TOOLS is on', () => {
    let app: INestApplication;
    /** Built, not started, unless a test starts its own. */
    let worker: TestingModule;

    beforeAll(async () => {
      app = await createTestApp(undefined, { systemTools: true });
      worker = await createWorker();
    });

    afterAll(async () => {
      await worker.close();
      await app.close();
    });

    const overview = async () => {
      const response = await request(app.getHttpServer()).get('/system/overview');
      expect(response.status).toBe(200);
      return response.body;
    };
    const setEmailFailure = (body: object) =>
      request(app.getHttpServer()).put('/system/email-failure').send(body);
    const retryEmail = (orderId: string) =>
      request(app.getHttpServer()).post(`/system/emails/${orderId}/retry`);
    const queueOf = (body: { queues: { queues: { name: string }[] } }, name: string) =>
      body.queues.queues.find((queue) => queue.name === name);

    describe('GET /system/overview', () => {
      it('is empty and healthy on a fresh system', async () => {
        expect(await overview()).toEqual({
          emailFailureMode: false,
          mailInboxUrl: TEST_ENV.MAILPIT_UI_URL,
          outbox: { unpublished: 0, deadLettered: 0, events: [] },
          queues: {
            redis: 'ok',
            queues: Object.values(QUEUE).map((name) => ({
              name,
              counts: { waiting: 0, delayed: 0, active: 0, completed: 0, failed: 0 },
              jobs: [],
            })),
          },
          emails: [],
        });
      });

      it('shows outbox rows with their delivery state, newest first, and counts the stuck ones', async () => {
        const orderId = await placeAndPay(app); // order.created and order.paid
        await db.outboxEvent.create({
          data: { type: 'order.exploded', payload: { orderId }, createdAt: await dbNow(1_000) },
        });
        await worker.get(OutboxRelayService).tick(); // publishes two, dead-letters one
        await db.outboxEvent.create({
          data: {
            type: 'refund.requested',
            payload: { orderId },
            createdAt: await dbNow(2_000),
            attempts: 2,
            lastError: 'Redis said no',
          },
        });

        const { outbox } = await overview();

        expect(outbox.unpublished).toBe(1);
        expect(outbox.deadLettered).toBe(1);
        expect(outbox.events).toHaveLength(4);
        expect(outbox.events[0]).toMatchObject({
          type: 'refund.requested',
          payload: { orderId },
          publishedAt: null,
          failedAt: null,
          attempts: 2,
          lastError: 'Redis said no',
        });
        expect(outbox.events[1]).toMatchObject({
          type: 'order.exploded',
          publishedAt: null,
          failedAt: expect.any(String),
          lastError: expect.stringContaining('No route'),
        });
        expect(outbox.events[2]).toMatchObject({
          type: 'order.paid',
          publishedAt: expect.any(String),
          failedAt: null,
          attempts: 0,
          lastError: null,
        });
        expect(outbox.events[3]).toMatchObject({ type: 'order.created', id: expect.any(String) });
      });

      it('shows queue counts and jobs with attempts and failure reason, and emails with error and recipient', async () => {
        mailer.failAlways('SMTP connection refused');
        const started = await createWorker(true);
        let orderId: string;
        try {
          orderId = await placeAndPay(app);
          await waitForEmail(orderId, 'failed');
          await waitFor(
            async () =>
              (await testQueues()[QUEUE.email].getFailedCount()) === 1 ? true : undefined,
            5_000,
            'the email job to be in the failed list',
          );
        } finally {
          await started.close();
        }

        const body = await overview();

        expect(queueOf(body, QUEUE.email)).toEqual({
          name: QUEUE.email,
          counts: { waiting: 0, delayed: 0, active: 0, completed: 0, failed: 1 },
          jobs: [
            {
              id: `email-${orderId}`,
              name: 'send-order-confirmation',
              state: 'failed',
              data: { orderId },
              attemptsMade: 3,
              maxAttempts: 3,
              failedReason: 'SMTP connection refused',
              createdAt: expect.any(String),
              processedAt: expect.any(String),
              finishedAt: expect.any(String),
            },
          ],
        });
        expect(queueOf(body, QUEUE.orderExpiry)).toMatchObject({
          counts: { waiting: 0, delayed: 1, active: 0, completed: 0, failed: 0 },
          jobs: [
            {
              id: `expire-${orderId}`,
              state: 'delayed',
              attemptsMade: 0,
              maxAttempts: 5,
              failedReason: null,
              finishedAt: null,
            },
          ],
        });
        expect(body.emails).toEqual([
          {
            orderId,
            type: 'order_confirmation',
            status: 'failed',
            attempts: 3,
            lastError: 'SMTP connection refused',
            sentAt: null,
            // The last send attempt: what the email sweep measures idle time from.
            lastActivityAt: (await notification(orderId)).lastActivityAt.toISOString(),
            // Shown here and nowhere in the customer API.
            recipient: 'alice@example.test',
          },
        ]);
      });

      it('shows at most the 50 newest outbox rows and the 20 newest jobs of a queue', async () => {
        const base = (await dbNow()).getTime();
        await db.outboxEvent.createMany({
          data: Array.from({ length: 55 }, (_, index) => ({
            type: 'order.paid',
            payload: { orderId: `order-${index}` },
            createdAt: new Date(base + index * 1_000),
            publishedAt: new Date(base + index * 1_000),
          })),
        });
        for (let index = 0; index < 25; index++) {
          await testQueues()[QUEUE.refund].add(
            'process-refund',
            { orderId: `order-${index}` },
            // An explicit creation time: jobs added within one millisecond would tie.
            {
              jobId: `refund-order-${index}`,
              delay: index % 2 === 0 ? 60_000 : 0,
              timestamp: base + index,
            },
          );
        }

        const body = await overview();

        expect(body.outbox.events).toHaveLength(50);
        expect(body.outbox.events[0].payload).toEqual({ orderId: 'order-54' });
        expect(body.outbox.events[49].payload).toEqual({ orderId: 'order-5' });
        const refunds = queueOf(body, QUEUE.refund) as unknown as {
          counts: object;
          jobs: { id: string; state: string }[];
        };
        expect(refunds.counts).toMatchObject({ waiting: 12, delayed: 13 });
        // Newest first across the states, not state by state.
        expect(refunds.jobs.map(({ id }) => id)).toEqual(
          Array.from({ length: 20 }, (_, index) => `refund-order-${24 - index}`),
        );
        expect(refunds.jobs[0]).toMatchObject({ state: 'delayed' });
        expect(refunds.jobs[1]).toMatchObject({ state: 'waiting' });
      });
    });

    describe('PUT /system/email-failure', () => {
      it('switches the email failure mode on and off', async () => {
        const on = await setEmailFailure({ enabled: true });

        expect(on.status).toBe(200);
        expect(on.body).toEqual({ enabled: true });
        expect((await overview()).emailFailureMode).toBe(true);

        const off = await setEmailFailure({ enabled: false });

        expect(off.body).toEqual({ enabled: false });
        expect((await overview()).emailFailureMode).toBe(false);
      });

      it.each([{}, { enabled: 'yes' }, { enabled: 1 }, { enabled: true, extra: 1 }])(
        'rejects the body %j',
        async (body) => {
          const response = await setEmailFailure(body);

          expect(response.status).toBe(422);
          expect(response.body.error.code).toBe('VALIDATION_FAILED');
          expect((await overview()).emailFailureMode).toBe(false);
        },
      );

      it('makes the worker fail emails while it is on; a retry sends them once it is off', async () => {
        const started = await createWorker(true);
        try {
          await setEmailFailure({ enabled: true });
          const orderId = await placeAndPay(app);
          await waitForEmail(orderId, 'failed');
          expect(await notification(orderId)).toMatchObject({
            attempts: 3,
            lastError: 'Simulated email outage',
          });
          expect(mailer.calls).toBe(0);
          // The payment was not affected by any of this.
          expect(await db.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({
            paymentStatus: 'paid',
          });
          await waitFor(
            async () =>
              (await testQueues()[QUEUE.email].getFailedCount()) === 1 ? true : undefined,
            5_000,
            'the email job to be in the failed list',
          );

          await setEmailFailure({ enabled: false });
          const retried = await retryEmail(orderId);

          expect(retried.status).toBe(202);
          expect(retried.body).toEqual({ orderId, status: 'pending' });
          await waitForEmail(orderId, 'sent');
          expect(mailer.sent.map(({ to }) => to)).toEqual(['alice@example.test']);
        } finally {
          await started.close();
        }
      });
    });

    describe('POST /system/emails/:orderId/retry', () => {
      const queuedEmailJobs = () =>
        testQueues()[QUEUE.email].getJobCountByTypes('waiting', 'delayed', 'active');

      it('answers 404 when the order has no email left to send', async () => {
        const sent = await placeAndPay(app);
        await worker.get(NotificationsService).sendOrderConfirmation(sent);

        // %00 is a NUL byte, which Postgres refuses in text: it must never get there.
        for (const orderId of [sent, UNKNOWN_ORDER, 'not-a-uuid', '%00']) {
          const response = await retryEmail(orderId);

          expect(response.status).toBe(404);
          expect(response.body.error.code).toBe('FAILED_EMAIL_NOT_FOUND');
        }
        expect(await queuedEmailJobs()).toBe(0);
      });

      it('answers 409 EMAIL_RETRY_NOT_NEEDED while the job of the email is still queued', async () => {
        const orderId = await placeAndPay(app);
        await worker.get(OutboxRelayService).tick();
        expect(await queuedEmailJobs()).toBe(1);

        const response = await retryEmail(orderId);

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('EMAIL_RETRY_NOT_NEEDED');
        expect(await queuedEmailJobs()).toBe(1);
        expect((await notification(orderId)).status).toBe('pending');
      });

      it('answers 409 EMAIL_RETRY_NOT_NEEDED for the email of an order refunded before it went out', async () => {
        const orderId = await placeAndPay(app);
        expect((await request(app.getHttpServer()).post(`/orders/${orderId}/refund`)).status).toBe(
          202,
        );

        const response = await retryEmail(orderId);

        expect(response.status).toBe(409);
        expect(response.body.error).toMatchObject({
          code: 'EMAIL_RETRY_NOT_NEEDED',
          message: expect.stringContaining('refunded'),
        });
        expect(await queuedEmailJobs()).toBe(0);
      });

      it('queues a pending email that has no job at all', async () => {
        // Paid, and nothing in Redis: a job that was lost looks like this.
        const orderId = await placeAndPay(app);
        expect(await queuedEmailJobs()).toBe(0);

        const response = await retryEmail(orderId);

        expect(response.status).toBe(202);
        expect(response.body).toEqual({ orderId, status: 'pending' });
        expect(await queuedEmailJobs()).toBe(1);
      });
    });
  });
});
