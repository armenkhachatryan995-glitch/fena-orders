import { type INestApplication, Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { DelayedError, Job } from 'bullmq';
import request from 'supertest';
import { TimeoutError } from '../src/common/with-timeout';
import { ConfigModule, ENV } from '../src/config/config.module';
import { loadEnv } from '../src/config/env';
import { EmailRetryModule } from '../src/notifications/email-retry.module';
import { EmailRetryService } from '../src/notifications/email-retry.service';
import { EmailProcessor } from '../src/notifications/email.processor';
import {
  EMAIL_GIVE_UP_AFTER_SECONDS,
  EMAIL_SWEEP_AFTER_SECONDS,
  EmailSweep,
} from '../src/notifications/email.sweep';
import { MAILER, type MailMessage } from '../src/notifications/mailer';
import { EMAIL_FAILURE_MODE_SETTING } from '../src/notifications/email-types';
import {
  NotificationsService,
  SEND_LEASE_MS,
  SEND_TIMEOUT_MS,
} from '../src/notifications/notifications.service';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { QUEUE } from '../src/queues/queue-names';
import { createTestApp } from './helpers/app';
import { Prisma } from '@prisma/client';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { releaseTogether } from './helpers/locks';
import { FakeMailer } from './helpers/mailer';
import { closeQueues, resetQueues, testQueues, waitFor } from './helpers/queues';
import { createTestWorker } from './helpers/worker';

/** EMAIL_MAX_ATTEMPTS of the test environment (test/helpers/test-env.ts). */
const MAX_ATTEMPTS = 3;

describe('order confirmation email', () => {
  let app: INestApplication;
  let mailer: FakeMailer;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
    await resetQueues();
    mailer = new FakeMailer();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    await closeQueues();
    await closeDb();
  });

  const newKey = () => `email-test-key-${++keyCounter}`;
  /** A paid order of Alice: 2 oak tables, with her (single-use) furniture coupon unless told not to. */
  const placeAndPay = async ({ coupon = true } = {}): Promise<string> => {
    const placed = await request(app.getHttpServer())
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({
        email: 'alice@example.test',
        items: [{ productId: 'prod_oak_table', quantity: 2 }],
        ...(coupon ? { couponCode: 'SOFA20' } : {}),
      });
    expect(placed.status).toBe(201);
    const paid = await request(app.getHttpServer())
      .post(`/orders/${placed.body.id}/payments`)
      .set('Idempotency-Key', newKey())
      .send({ outcome: 'succeed' });
    expect(paid.status).toBe(201);
    return placed.body.id as string;
  };
  const notification = (orderId: string) =>
    db.emailNotification.findFirstOrThrow({ where: { orderId, type: 'order_confirmation' } });
  const order = (id: string) => db.order.findUniqueOrThrow({ where: { id } });
  const emailJob = (orderId: string) => testQueues()[QUEUE.email].getJob(`email-${orderId}`);
  const setFailureMode = (value: 'on' | 'off') =>
    db.systemSetting.upsert({
      where: { key: EMAIL_FAILURE_MODE_SETTING },
      create: { key: EMAIL_FAILURE_MODE_SETTING, value },
      update: { value },
    });
  /** The worker with the fake mailer in place of SMTP. */
  const createWorker = (start = false, fake: FakeMailer = mailer) =>
    createTestWorker({
      start,
      customize: (builder) => builder.overrideProvider(MAILER).useValue(fake),
    });
  const waitForStatus = (orderId: string, status: string) =>
    waitFor(
      async () => ((await notification(orderId)).status === status ? true : undefined),
      10_000,
      `the email of order ${orderId} to become ${status}`,
    );

  const waitForJobState = (orderId: string, state: string, jobId = `email-${orderId}`) =>
    waitFor(
      async () => {
        const job = await testQueues()[QUEUE.email].getJob(jobId);
        return (await job?.getState()) === state ? job : undefined;
      },
      10_000,
      `job ${jobId} to be ${state}`,
    );

  /** The worker is built but not started: each test calls the service by hand. */
  describe('sending', () => {
    let worker: TestingModule;
    let notifications: NotificationsService;

    beforeEach(async () => {
      worker = await createWorker();
      notifications = worker.get(NotificationsService);
    });

    afterEach(async () => {
      await worker.close();
    });

    it('is recorded as pending by the payment itself, before anything is sent', async () => {
      const orderId = await placeAndPay();

      expect(await notification(orderId)).toMatchObject({
        status: 'pending',
        attempts: 0,
        lastError: null,
        sentAt: null,
      });
      expect(mailer.calls).toBe(0);
    });

    it('is dated by the database clock: created at the moment of the payment', async () => {
      const orderId = await placeAndPay();

      // `paidAt` is the database's `now()` of the payment transaction. Prisma's
      // own default would be the clock of the API instance, a different moment.
      const { paidAt } = await order(orderId);
      expect(await notification(orderId)).toMatchObject({
        createdAt: paidAt,
        lastActivityAt: paidAt,
      });
    });

    it('notes the moment of every send attempt, on the database clock', async () => {
      const orderId = await placeAndPay();
      await db.emailNotification.updateMany({
        where: { orderId },
        data: { lastActivityAt: await dbNow(-3_600_000) },
      });
      mailer.failTimes(1);
      const before = await dbNow();

      await expect(notifications.sendOrderConfirmation(orderId)).rejects.toThrow();

      const { lastActivityAt } = await notification(orderId);
      expect(lastActivityAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(lastActivityAt.getTime()).toBeLessThanOrEqual((await dbNow()).getTime());
    });

    it('sends the confirmation to the customer and marks it sent on the database clock', async () => {
      const orderId = await placeAndPay();
      const before = await dbNow();

      await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
        outcome: 'sent',
      });

      expect(mailer.sent).toHaveLength(1);
      const message = mailer.sent[0] as MailMessage;
      const reference = orderId.slice(0, 8).toUpperCase();
      expect(message.to).toBe('alice@example.test');
      expect(message.subject).toContain(reference);
      expect(message.text).toContain(orderId);
      expect(message.text).toContain('2 x ');
      expect(message.html).toContain('SOFA20');
      const sent = await notification(orderId);
      expect(sent).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
      // The same notification always carries the same key: what a real
      // provider would deduplicate on.
      expect(message.idempotencyKey).toBe(sent.id);
      expect(sent.sentAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(sent.sentAt?.getTime()).toBeLessThanOrEqual((await dbNow()).getTime());
    });

    it('does not send again once the notification is sent', async () => {
      const orderId = await placeAndPay();
      await notifications.sendOrderConfirmation(orderId);

      await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
        outcome: 'already_sent',
      });

      expect(mailer.calls).toBe(1);
      expect((await notification(orderId)).attempts).toBe(1);
    });

    it('records a failed attempt, leaves the order paid and succeeds on the next try', async () => {
      const orderId = await placeAndPay();
      mailer.failTimes(1, 'SMTP connection refused');

      await expect(notifications.sendOrderConfirmation(orderId)).rejects.toThrow(
        'SMTP connection refused',
      );

      expect(await notification(orderId)).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: 'SMTP connection refused',
        sentAt: null,
      });
      expect(await order(orderId)).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });

      // The failed attempt gave its claim back: the retry need not wait.
      await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
        outcome: 'sent',
      });
      expect(await notification(orderId)).toMatchObject({
        status: 'sent',
        attempts: 2,
        lastError: null,
      });
    });

    it('fails on purpose while the email failure switch is on', async () => {
      const orderId = await placeAndPay();
      await setFailureMode('on');

      await expect(notifications.sendOrderConfirmation(orderId)).rejects.toThrow(
        'Simulated email outage',
      );

      expect(mailer.calls).toBe(0);
      expect(await notification(orderId)).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: 'Simulated email outage',
      });

      await setFailureMode('off');
      await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
        outcome: 'sent',
      });
    });

    it('lets only the first of two send calls through while its send is in flight', async () => {
      const orderId = await placeAndPay();
      const secondWorker = await createWorker();
      try {
        // The first worker is held inside the mailer, so the second one is
        // certain to arrive while the send is in flight.
        const held = mailer.holdNextSend();
        const first = notifications.sendOrderConfirmation(orderId);
        await held.entered;

        const second = await secondWorker.get(NotificationsService).sendOrderConfirmation(orderId);

        // Told to look again when the first worker's claim runs out.
        expect(second).toEqual({ outcome: 'busy', retryInMs: expect.any(Number) });
        const { retryInMs } = second as { retryInMs: number };
        expect(retryInMs).toBeGreaterThan(SEND_LEASE_MS - 10_000);
        expect(retryInMs).toBeLessThanOrEqual(SEND_LEASE_MS);

        held.release();
        await expect(first).resolves.toEqual({ outcome: 'sent' });
        await expect(
          secondWorker.get(NotificationsService).sendOrderConfirmation(orderId),
        ).resolves.toEqual({ outcome: 'already_sent' });
      } finally {
        await secondWorker.close();
      }
      expect(mailer.calls).toBe(1);
      expect(await notification(orderId)).toMatchObject({ status: 'sent', attempts: 1 });
    });

    it('sends after the claim of a worker that died mid-send has run out', async () => {
      const orderId = await placeAndPay();
      // What a crash between claim and result leaves behind.
      await db.emailNotification.updateMany({
        where: { orderId },
        data: { attempts: 1, claimedUntil: await dbNow(-1_000) },
      });

      await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
        outcome: 'sent',
      });

      expect(await notification(orderId)).toMatchObject({
        status: 'sent',
        attempts: 2,
        claimedUntil: null,
      });
    });

    describe('a worker that outlived its claim', () => {
      /**
       * Worker A is held inside the mailer and its claim is moved into the
       * past: what a stalled process (a long GC pause, a frozen container)
       * looks like to everyone else. A slow mail server alone cannot do this,
       * the send is cut off long before the lease ends (see `SEND_TIMEOUT_MS`).
       */
      const outliveClaim = async (orderId: string, lastAttempt: boolean) => {
        const held = mailer.holdNextSend();
        const run = notifications.sendOrderConfirmation(orderId, { lastAttempt });
        await held.entered;
        await db.emailNotification.updateMany({
          where: { orderId },
          data: { claimedUntil: await dbNow(-1_000) },
        });
        return { held, run };
      };

      it('cannot overwrite the result of the worker that took over, even on its last attempt', async () => {
        const orderId = await placeAndPay();
        const a = await outliveClaim(orderId, true);

        // The lease is over, so a second run may send: this second email is
        // the stated at-least-once window of a lease that was outlived.
        await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
          outcome: 'sent',
        });
        const sentAt = (await notification(orderId)).sentAt;

        a.held.fail('SMTP connection lost');
        // A's failure is stale news about an email that has gone out: its job
        // ends quietly instead of failing with a misleading error.
        await expect(a.run).resolves.toEqual({ outcome: 'already_sent' });

        expect(await notification(orderId)).toMatchObject({
          status: 'sent',
          lastError: null,
          attempts: 2,
          sentAt,
        });
        expect(mailer.calls).toBe(2);
        // Nothing is left to retry: a third run sends nothing.
        await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
          outcome: 'already_sent',
        });
        expect(mailer.calls).toBe(2);
      });

      it('cannot give away the claim of the worker that is sending now', async () => {
        const orderId = await placeAndPay();
        const a = await outliveClaim(orderId, false);
        const b = mailer.holdNextSend();
        const runB = notifications.sendOrderConfirmation(orderId);
        await b.entered;

        a.held.fail('SMTP connection lost');
        // Not sent yet, so A's job fails as usual and its retry looks again.
        await expect(a.run).rejects.toThrow('SMTP connection lost');

        // B still owns the notification: no third run can send next to it.
        const during = await notification(orderId);
        expect(during).toMatchObject({ status: 'pending', lastError: null, attempts: 2 });
        expect(during.claimedUntil).not.toBeNull();
        await expect(notifications.sendOrderConfirmation(orderId)).resolves.toMatchObject({
          outcome: 'busy',
        });

        b.release();
        await expect(runB).resolves.toEqual({ outcome: 'sent' });
        expect(mailer.calls).toBe(2);
      });

      it('still records its own late success, which a failure of the other worker cannot undo', async () => {
        const orderId = await placeAndPay();
        const a = await outliveClaim(orderId, false);
        const b = mailer.holdNextSend();
        const runB = notifications.sendOrderConfirmation(orderId, { lastAttempt: true });
        await b.entered;

        // The mail server accepted A's message: that is a fact whoever holds
        // the claim, and recording it saves the customer a further copy.
        a.held.release();
        await expect(a.run).resolves.toEqual({ outcome: 'sent' });
        b.fail('SMTP connection lost');
        await expect(runB).resolves.toEqual({ outcome: 'already_sent' });

        expect(await notification(orderId)).toMatchObject({ status: 'sent', lastError: null });
        expect(mailer.sent).toHaveLength(1);
      });
    });

    it('gives up on a mail server that hangs at the send timeout, long before the lease ends', async () => {
      // The whole attempt is bounded, and by so much less than the lease that
      // a claim cannot run out under a worker that is merely waiting.
      expect(SEND_TIMEOUT_MS).toBeLessThanOrEqual(SEND_LEASE_MS / 2);
      const orderId = await placeAndPay();
      // Accepts the connection and never answers.
      mailer.beforeSend = () => new Promise<void>(() => undefined);

      await expect(
        notifications.sendOrderConfirmation(orderId, { timeoutMs: 100 }),
      ).rejects.toThrow('Timed out after 100 ms');

      // Recorded as a failed attempt, but the claim is kept: the abandoned
      // send is not cancelled, and the rest of the lease covers it.
      const after = await notification(orderId);
      expect(after).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: 'Timed out after 100 ms',
      });
      expect(after.claimedUntil).not.toBeNull();
    }, 5_000);

    it('keeps the claim after a send that was cut off, so a retry cannot send a second copy next to it', async () => {
      const orderId = await placeAndPay();
      // The mail server answers after the time limit: the abandoned send still delivers.
      mailer.beforeSend = () => new Promise<void>((resolve) => setTimeout(resolve, 300));

      await expect(
        notifications.sendOrderConfirmation(orderId, { timeoutMs: 100 }),
      ).rejects.toThrow('Timed out after 100 ms');
      // What the job's retry does two seconds later: it must wait for the lease.
      await expect(notifications.sendOrderConfirmation(orderId)).resolves.toMatchObject({
        outcome: 'busy',
      });

      await waitFor(
        async () => (mailer.sent.length === 1 ? true : undefined),
        2_000,
        'the abandoned send to be delivered',
      );
      expect(mailer.calls).toBe(1);
    }, 5_000);

    it('still gives the claim back after a send that failed outright', async () => {
      const orderId = await placeAndPay();
      mailer.failTimes(1, 'SMTP said 550');

      await expect(
        notifications.sendOrderConfirmation(orderId, { timeoutMs: 100 }),
      ).rejects.toThrow('SMTP said 550');

      expect((await notification(orderId)).claimedUntil).toBeNull();
    });

    describe('of an order refunded before the email went out', () => {
      const refund = async (orderId: string) => {
        const response = await request(app.getHttpServer()).post(`/orders/${orderId}/refund`);
        expect(response.status).toBe(202);
      };

      it('is not sent, and the notification says why', async () => {
        const orderId = await placeAndPay();
        await refund(orderId);

        await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
          outcome: 'order_refunded',
        });

        expect(mailer.calls).toBe(0);
        expect(await notification(orderId)).toMatchObject({
          status: 'failed',
          lastError: 'Not sent: the order was refunded first',
        });
      });

      it('is not sent when the refund has completed either', async () => {
        const orderId = await placeAndPay();
        await refund(orderId);
        await db.order.update({ where: { id: orderId }, data: { paymentStatus: 'refunded' } });

        await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
          outcome: 'order_refunded',
        });
        expect(mailer.calls).toBe(0);
      });

      it('is not sent by a job that was already retrying when the refund came', async () => {
        const orderId = await placeAndPay();
        mailer.failTimes(1);
        await expect(notifications.sendOrderConfirmation(orderId)).rejects.toThrow();
        await refund(orderId);
        mailer.recover();

        await expect(notifications.sendOrderConfirmation(orderId)).resolves.toEqual({
          outcome: 'order_refunded',
        });
        expect(mailer.calls).toBe(1);
        expect(mailer.sent).toHaveLength(0);
      });
    });

    it('reports an order that has no notification', async () => {
      await expect(
        notifications.sendOrderConfirmation('00000000-0000-4000-8000-000000000000'),
      ).resolves.toEqual({ outcome: 'not_found' });
      expect(mailer.calls).toBe(0);
    });

    describe('email job', () => {
      const job = (orderId: string, attemptsMade: number, extra: object = {}) =>
        ({
          id: `email-${orderId}`,
          data: { orderId },
          attemptsMade,
          opts: { attempts: MAX_ATTEMPTS },
          ...extra,
        }) as unknown as Job<{ orderId: string }>;

      it('goes back to sleep without using an attempt while another worker is sending', async () => {
        const orderId = await placeAndPay();
        await db.emailNotification.updateMany({
          where: { orderId },
          data: { attempts: 1, claimedUntil: await dbNow(30_000) },
        });
        const moveToDelayed = jest.fn().mockResolvedValue(undefined);

        await expect(
          worker.get(EmailProcessor).process(job(orderId, 0, { moveToDelayed }), 'lock-token'),
        ).rejects.toBeInstanceOf(DelayedError);

        const [wakeAt, token] = moveToDelayed.mock.calls[0] as [number, string];
        expect(token).toBe('lock-token');
        expect(wakeAt - Date.now()).toBeGreaterThan(20_000);
        expect(wakeAt - Date.now()).toBeLessThanOrEqual(31_000);
        expect(mailer.calls).toBe(0);
        expect((await notification(orderId)).attempts).toBe(1);
      });

      it('keeps the notification pending while the job has attempts left', async () => {
        const orderId = await placeAndPay();
        mailer.failAlways();

        await expect(
          worker.get(EmailProcessor).process(job(orderId, MAX_ATTEMPTS - 2)),
        ).rejects.toThrow('SMTP connection refused');

        expect((await notification(orderId)).status).toBe('pending');
      });

      it('marks the notification failed when the last attempt of the job fails', async () => {
        const orderId = await placeAndPay();
        mailer.failAlways('SMTP said 451');

        await expect(
          worker.get(EmailProcessor).process(job(orderId, MAX_ATTEMPTS - 1)),
        ).rejects.toThrow('SMTP said 451');

        expect(await notification(orderId)).toMatchObject({
          status: 'failed',
          lastError: 'SMTP said 451',
          claimedUntil: null,
        });
      });
    });
  });

  /** The whole path: payment -> outbox -> relay -> email queue -> processor. */
  describe('started worker', () => {
    let worker: TestingModule;

    beforeEach(async () => {
      worker = await createWorker(true);
    });

    afterEach(async () => {
      await worker.close();
    });

    it('sends one confirmation for a paid order', async () => {
      const orderId = await placeAndPay();

      await waitForStatus(orderId, 'sent');

      expect(mailer.sent.map(({ to }) => to)).toEqual(['alice@example.test']);
      expect(await notification(orderId)).toMatchObject({ attempts: 1, lastError: null });
      expect((await notification(orderId)).sentAt).toBeInstanceOf(Date);
      const job = await waitForJobState(orderId, 'completed');
      expect(job.returnvalue).toBe('sent');
    });

    it('retries until the mail server is back and leaves the order paid throughout', async () => {
      const statusesSeenWhileSending: string[] = [];
      mailer.beforeSend = async (_message, call) => {
        const { paymentStatus } = await db.order.findFirstOrThrow();
        statusesSeenWhileSending.push(paymentStatus);
        if (call <= 2) throw new Error('SMTP connection refused');
      };
      const orderId = await placeAndPay();

      await waitForStatus(orderId, 'sent');

      expect(await notification(orderId)).toMatchObject({ attempts: 3, lastError: null });
      expect(mailer.sent).toHaveLength(1);
      expect(statusesSeenWhileSending).toEqual(['paid', 'paid', 'paid']);
      expect(await order(orderId)).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
    });

    it('gives up after the last attempt: failed with the error, job in the failed list, order still paid', async () => {
      mailer.failAlways('SMTP connection refused');
      const orderId = await placeAndPay();

      await waitForStatus(orderId, 'failed');

      expect(await notification(orderId)).toMatchObject({
        attempts: MAX_ATTEMPTS,
        lastError: 'SMTP connection refused',
        sentAt: null,
      });
      expect(mailer.calls).toBe(MAX_ATTEMPTS);
      const job = await waitForJobState(orderId, 'failed');
      expect(job.attemptsMade).toBe(MAX_ATTEMPTS);
      expect(job.failedReason).toBe('SMTP connection refused');
      expect(await order(orderId)).toMatchObject({ paymentStatus: 'paid', status: 'confirmed' });
    });

    it('does not send again when the job is delivered a second time', async () => {
      const orderId = await placeAndPay();
      await waitForStatus(orderId, 'sent');

      // The event is published again after the first job was trimmed from
      // Redis: BullMQ no longer knows the job id, so a second job runs. Only
      // the database can tell that the email went out already.
      const duplicateId = `email-${orderId}-again`;
      await testQueues()[QUEUE.email].add(
        'send-order-confirmation',
        { orderId },
        { jobId: duplicateId },
      );

      const duplicate = await waitForJobState(orderId, 'completed', duplicateId);
      expect(duplicate.returnvalue).toBe('already_sent');
      expect(mailer.calls).toBe(1);
      expect((await notification(orderId)).attempts).toBe(1);
    });

    describe('retryFailed', () => {
      let tools: TestingModule;
      let retry: EmailRetryService;

      beforeEach(async () => {
        // The retry service as the API's system module will hold it: with the
        // queues, without any processor.
        tools = await Test.createTestingModule({
          imports: [ConfigModule, PrismaModule, EmailRetryModule],
        }).compile();
        retry = tools.get(EmailRetryService);
      });

      afterEach(async () => {
        await tools.close();
      });

      const failEmail = async (): Promise<string> => {
        mailer.failAlways();
        const orderId = await placeAndPay();
        await waitForStatus(orderId, 'failed');
        await waitForJobState(orderId, 'failed');
        return orderId;
      };

      it('sends a failed email once the mail server has recovered', async () => {
        const orderId = await failEmail();
        mailer.recover();

        await expect(retry.retryFailed(orderId)).resolves.toBe('queued');

        await waitForStatus(orderId, 'sent');
        expect(mailer.sent).toHaveLength(1);
        // Attempts keep counting: three failed, one succeeded.
        expect(await notification(orderId)).toMatchObject({
          attempts: MAX_ATTEMPTS + 1,
          lastError: null,
        });
        expect((await emailJob(orderId))?.opts.attempts).toBe(MAX_ATTEMPTS);
      });

      it('gives the retried job its full number of attempts again', async () => {
        const orderId = await failEmail();
        // Still down for two more sends, then back.
        mailer.failTimes(MAX_ATTEMPTS + 2);

        await expect(retry.retryFailed(orderId)).resolves.toBe('queued');

        await waitForStatus(orderId, 'sent');
        expect((await notification(orderId)).attempts).toBe(MAX_ATTEMPTS + 3);
      });

      it('works when the failed job is no longer in Redis', async () => {
        const orderId = await failEmail();
        await (await emailJob(orderId))?.remove();
        mailer.recover();

        await expect(retry.retryFailed(orderId)).resolves.toBe('queued');

        await waitForStatus(orderId, 'sent');
        expect(mailer.sent).toHaveLength(1);
        const job = await waitForJobState(orderId, 'completed');
        // Same job as the relay would add: its id, attempts and backoff.
        expect(job.opts).toMatchObject({
          attempts: MAX_ATTEMPTS,
          backoff: { type: 'exponential' },
        });
      });

      it('shows the email as pending as soon as the retry is accepted', async () => {
        const orderId = await failEmail();
        // The retried send is held, so the state in between can be looked at.
        const held = mailer.holdNextSend();

        await retry.retryFailed(orderId);
        await held.entered;

        expect((await notification(orderId)).status).toBe('pending');
        held.release();
        await waitForStatus(orderId, 'sent');
      });

      it('refuses when the order has no email left to send', async () => {
        const orderId = await placeAndPay();
        await waitForStatus(orderId, 'sent');

        await expect(retry.retryFailed(orderId)).resolves.toBe('not_found');
        await expect(retry.retryFailed('00000000-0000-4000-8000-000000000000')).resolves.toBe(
          'not_found',
        );
        await expect(retry.retryFailed('not-a-uuid')).resolves.toBe('not_found');

        expect(mailer.calls).toBe(1);
      });

      it('refuses the email of an order that was refunded before it went out', async () => {
        const orderId = await failEmail();
        const refunded = await request(app.getHttpServer()).post(`/orders/${orderId}/refund`);
        expect(refunded.status).toBe(202);
        mailer.recover();

        await expect(retry.retryFailed(orderId)).resolves.toBe('order_refunded');

        expect(mailer.sent).toHaveLength(0);
        expect((await notification(orderId)).status).toBe('failed');
      });

      it.each(['failed', 'gone'] as const)(
        'recovers an email that is still pending although its job is %s',
        async (jobIs) => {
          const orderId = await failEmail();
          // What is left when the last attempt could not even record its
          // failure (the database was away): a dead job, and a notification
          // that still says "pending".
          await db.emailNotification.updateMany({
            where: { orderId },
            data: { status: 'pending' },
          });
          if (jobIs === 'gone') await (await emailJob(orderId))?.remove();
          mailer.recover();

          await expect(retry.retryFailed(orderId)).resolves.toBe('queued');

          await waitForStatus(orderId, 'sent');
          expect(mailer.sent).toHaveLength(1);
        },
      );

      it('changes nothing while the job is still running, even if the notification already says failed', async () => {
        // The last attempt is held inside the mailer: the job is active.
        let entered!: () => void;
        const lastAttemptEntered = new Promise<void>((resolve) => (entered = resolve));
        let failLastAttempt!: () => void;
        const gate = new Promise<void>((_, reject) => {
          failLastAttempt = () => reject(new Error('SMTP connection refused'));
        });
        mailer.beforeSend = async (_message, call) => {
          if (call < MAX_ATTEMPTS) throw new Error('SMTP connection refused');
          if (call === MAX_ATTEMPTS) {
            entered();
            await gate;
          }
        };
        const orderId = await placeAndPay();
        await lastAttemptEntered;
        await waitForJobState(orderId, 'active');
        // For a moment after the last attempt has failed, the notification is
        // `failed` while BullMQ has not moved the job to its failed list yet.
        await db.emailNotification.updateMany({ where: { orderId }, data: { status: 'failed' } });

        await expect(retry.retryFailed(orderId)).resolves.toBe('already_queued');

        // Nothing was queued, so the email must not be shown as on its way.
        expect((await notification(orderId)).status).toBe('failed');
        failLastAttempt();
        await waitForJobState(orderId, 'failed');
        // Now the job is dead, and the same retry works.
        await expect(retry.retryFailed(orderId)).resolves.toBe('queued');
        await waitForStatus(orderId, 'sent');
        expect(mailer.sent).toHaveLength(1);
      });

      it('queues the email once when two retries arrive at the same moment', async () => {
        const orderId = await failEmail();
        mailer.recover();
        // Both retries are held at `job.retry` until the second has arrived:
        // both have seen the job as failed, so one of them is certain to ask
        // BullMQ to retry a job that is no longer in the failed list.
        const realRetry = Job.prototype.retry;
        let arrived = 0;
        let open!: () => void;
        const both = new Promise<void>((resolve) => (open = resolve));
        jest.spyOn(Job.prototype, 'retry').mockImplementation(async function (
          this: Job,
          ...args: Parameters<Job['retry']>
        ) {
          if (++arrived === 2) open();
          await both;
          return realRetry.apply(this, args);
        });

        const outcomes = await Promise.all([
          retry.retryFailed(orderId),
          retry.retryFailed(orderId),
        ]);

        expect(arrived).toBe(2);
        expect([...outcomes].sort()).toEqual(['already_queued', 'queued']);
        await waitForStatus(orderId, 'sent');
        expect(mailer.sent).toHaveLength(1);
      });
    });

    describe('a job that BullMQ gave up on', () => {
      it('marks the email failed when the job died without the send ever recording it', async () => {
        // Every attempt fails before the service can record anything, as it
        // does when the database is away or the job is failed as stalled.
        const send = jest
          .spyOn(worker.get(NotificationsService), 'sendOrderConfirmation')
          .mockRejectedValue(new Error('database is gone'));
        const orderId = await placeAndPay();

        await waitForStatus(orderId, 'failed');

        expect(await notification(orderId)).toMatchObject({
          attempts: 0,
          lastError: 'database is gone',
        });
        expect(mailer.calls).toBe(0);
        // And from there it is an ordinary failed email.
        send.mockRestore();
        await waitForJobState(orderId, 'failed');
        const tools = await Test.createTestingModule({
          imports: [ConfigModule, PrismaModule, EmailRetryModule],
        }).compile();
        try {
          await expect(tools.get(EmailRetryService).retryFailed(orderId)).resolves.toBe('queued');
          await waitForStatus(orderId, 'sent');
        } finally {
          await tools.close();
        }
      });

      const finishedJob = (orderId: string, finishedOn: number | undefined) =>
        ({
          id: `email-${orderId}`,
          data: { orderId },
          attemptsMade: 1,
          opts: { attempts: MAX_ATTEMPTS },
          finishedOn,
        }) as unknown as Job<{ orderId: string }>;
      const stalled = new Error('job stalled more than allowable limit');

      it('leaves the email pending after a failed attempt that will be retried', async () => {
        const send = jest
          .spyOn(worker.get(NotificationsService), 'sendOrderConfirmation')
          .mockResolvedValue({ outcome: 'busy', retryInMs: 60_000 });
        const orderId = await placeAndPay();

        await worker.get(EmailProcessor).onFailed(finishedJob(orderId, undefined), stalled);

        expect(await notification(orderId)).toMatchObject({ status: 'pending', lastError: null });
        send.mockRestore();
      });

      it('never turns a sent email into a failed one', async () => {
        const orderId = await placeAndPay();
        await waitForStatus(orderId, 'sent');

        await worker.get(EmailProcessor).onFailed(finishedJob(orderId, Date.now()), stalled);

        expect(await notification(orderId)).toMatchObject({ status: 'sent', lastError: null });
      });
    });
  });

  /**
   * The slow second tier of retries: unsent emails that nothing has touched
   * for EMAIL_SWEEP_AFTER_SECONDS are queued again. `worker` is built but not
   * started, so no job runs unless a test starts a second, running worker.
   */
  describe('sweep', () => {
    let worker: TestingModule;
    let sweep: EmailSweep;
    let others: TestingModule[];

    beforeEach(async () => {
      worker = await createWorker();
      sweep = worker.get(EmailSweep);
      others = [];
    });

    afterEach(async () => {
      for (const other of [...others, worker]) await other.close();
    });

    const another = async (start: boolean): Promise<TestingModule> => {
      const other = await createWorker(start);
      others.push(other);
      return other;
    };

    /**
     * Makes the email look untouched for `idleSeconds` and created
     * `createdSecondsAgo` ago, on the database clock: time is moved in the
     * data, never waited out.
     */
    const age = async (orderId: string, idleSeconds: number, createdSecondsAgo = idleSeconds) => {
      const updated = await db.$executeRaw`
        UPDATE "EmailNotification"
        SET "lastActivityAt" = now() - ${idleSeconds}::int * interval '1 second',
            "createdAt" = now() - ${createdSecondsAgo}::int * interval '1 second'
        WHERE "orderId" = ${orderId}`;
      if (updated !== 1) throw new Error(`Order ${orderId} has no email`);
    };

    /**
     * A paid order whose email job never reached Redis or was lost there:
     * the notification is `pending` and nothing is behind it.
     */
    const placeOrphan = async (idleSeconds = EMAIL_SWEEP_AFTER_SECONDS * 2, coupon = true) => {
      const orderId = await placeAndPay({ coupon });
      await db.outboxEvent.deleteMany();
      await age(orderId, idleSeconds);
      return orderId;
    };

    /** An email that a running worker has given up on: `failed`, job in the failed list. */
    const placeFailed = async (): Promise<string> => {
      await another(true);
      mailer.failAlways();
      const orderId = await placeAndPay();
      await waitForStatus(orderId, 'failed');
      await waitForJobState(orderId, 'failed');
      return orderId;
    };

    const emailJobs = () => testQueues()[QUEUE.email].getJobCountByTypes('waiting', 'active');

    it('sends a failed email by itself once the mail server is back and the email has been idle long enough', async () => {
      const orderId = await placeFailed();
      mailer.recover();
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS + 1);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 1, queued: 1 });

      await waitForStatus(orderId, 'sent');
      expect(mailer.sent).toHaveLength(1);
      expect(await notification(orderId)).toMatchObject({
        attempts: MAX_ATTEMPTS + 1,
        lastError: null,
      });
      // Nothing is left for the next sweep.
      await expect(sweep.sweep()).resolves.toEqual({ taken: 0, queued: 0 });
    });

    it('creates the job again when it was lost from Redis, and the email is sent', async () => {
      const orderId = await placeAndPay();
      await expect(worker.get(OutboxRelayService).tick()).resolves.toBeGreaterThanOrEqual(1);
      expect(await emailJob(orderId)).toBeDefined();
      // Redis is wiped. The outbox row is published, so the relay is done
      // with it: from here on nothing but the sweep knows about the email.
      await resetQueues();
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS + 1);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 1, queued: 1 });

      // The same job as the relay would add.
      expect((await emailJob(orderId))?.opts).toMatchObject({
        attempts: MAX_ATTEMPTS,
        backoff: { type: 'exponential' },
      });
      await another(true);
      await waitForStatus(orderId, 'sent');
      expect(mailer.sent).toHaveLength(1);
    });

    it('leaves an email alone until it has been idle long enough, and a sent one for ever', async () => {
      const young = await placeOrphan(EMAIL_SWEEP_AFTER_SECONDS - 30);
      const sent = await placeAndPay({ coupon: false });
      await worker.get(NotificationsService).sendOrderConfirmation(sent);
      await age(sent, EMAIL_SWEEP_AFTER_SECONDS * 2);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 0, queued: 0 });

      expect(await emailJobs()).toBe(0);
      expect(await notification(young)).toMatchObject({ status: 'pending', attempts: 0 });
      expect(mailer.calls).toBe(1);
    });

    it('queues nothing for an email whose job is still waiting, and looks again one idle period later', async () => {
      const orderId = await placeAndPay();
      await worker.get(OutboxRelayService).tick();
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS + 1);
      const before = await dbNow();

      await expect(sweep.sweep()).resolves.toEqual({ taken: 1, queued: 0 });

      expect(await emailJobs()).toBe(1);
      expect(await (await emailJob(orderId))?.getState()).toBe('waiting');
      const after = await notification(orderId);
      expect(after).toMatchObject({ status: 'pending', attempts: 0 });
      // Taking it noted the moment, so the next sweep does not pick it again.
      expect(after.lastActivityAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      await expect(sweep.sweep()).resolves.toEqual({ taken: 0, queued: 0 });
    });

    it('leaves the email of an order that was refunded before it went out', async () => {
      const orderId = await placeOrphan();
      const refunded = await request(app.getHttpServer()).post(`/orders/${orderId}/refund`);
      expect(refunded.status).toBe(202);
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS * 2);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 0, queued: 0 });
      expect(mailer.calls).toBe(0);
    });

    it('leaves an email that is still claimed by a sending worker', async () => {
      const orderId = await placeOrphan();
      await db.emailNotification.updateMany({
        where: { orderId },
        data: { claimedUntil: await dbNow(30_000) },
      });

      await expect(sweep.sweep()).resolves.toEqual({ taken: 0, queued: 0 });
    });

    it('gives up on an email older than the give-up age: it stays failed for a human', async () => {
      const orderId = await placeFailed();
      mailer.recover();
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS + 1, EMAIL_GIVE_UP_AFTER_SECONDS + 1);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 0, queued: 0 });

      expect(await notification(orderId)).toMatchObject({
        status: 'failed',
        attempts: MAX_ATTEMPTS,
      });
      expect(mailer.sent).toHaveLength(0);
      // A minute younger and it is still retried.
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS + 1, EMAIL_GIVE_UP_AFTER_SECONDS - 60);
      await expect(sweep.sweep()).resolves.toEqual({ taken: 1, queued: 1 });
      await waitForStatus(orderId, 'sent');
    });

    it('sends one email when two sweeps go for the same notification at the same moment', async () => {
      const orderId = await placeFailed();
      mailer.recover();
      await age(orderId, EMAIL_SWEEP_AFTER_SECONDS + 1);
      const second = await another(false);

      // The row is held until both sweeps are waiting for it: both have found
      // the email idle, and they are let go against each other.
      const lockEmail = Prisma.sql`SELECT 1 FROM "EmailNotification" WHERE "orderId" = ${orderId} FOR UPDATE`;
      const results = await releaseTogether(lockEmail, 2, () =>
        Promise.all([sweep.sweep(), second.get(EmailSweep).sweep()]),
      );

      expect(results.map(({ taken }) => taken).sort()).toEqual([0, 1]);
      expect(results[0].queued + results[1].queued).toBe(1);
      await waitForStatus(orderId, 'sent');
      expect(mailer.sent).toHaveLength(1);
      expect((await notification(orderId)).attempts).toBe(MAX_ATTEMPTS + 1);
    });

    it('takes the longest idle emails first, up to its batch size', async () => {
      const recent = await placeOrphan(EMAIL_SWEEP_AFTER_SECONDS + 10);
      const oldest = await placeOrphan(EMAIL_SWEEP_AFTER_SECONDS + 600, false);
      const older = await placeOrphan(EMAIL_SWEEP_AFTER_SECONDS + 300, false);

      await expect(sweep.sweep(2)).resolves.toEqual({ taken: 2, queued: 2 });

      expect(await emailJob(oldest)).toBeDefined();
      expect(await emailJob(older)).toBeDefined();
      expect(await emailJob(recent)).toBeUndefined();
    });

    it('carries on and reports it when one email cannot be queued', async () => {
      const broken = await placeOrphan(EMAIL_SWEEP_AFTER_SECONDS + 600);
      const healthy = await placeOrphan(EMAIL_SWEEP_AFTER_SECONDS + 10, false);
      const retry = worker.get(EmailRetryService);
      const realRetry = retry.retryFailed.bind(retry);
      jest
        .spyOn(retry, 'retryFailed')
        .mockImplementation(async (orderId) =>
          orderId === broken ? Promise.reject(new Error('job is corrupt')) : realRetry(orderId),
        );
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 2, queued: 1 });

      expect(await emailJob(healthy)).toBeDefined();
      expect(
        logged.mock.calls.some(([message]) => String(message).includes(`order ${broken}`)),
      ).toBe(true);
    });

    it('stops a batch when Redis does not answer, instead of waiting out the timeout for every email', async () => {
      await placeOrphan();
      await placeOrphan(undefined, false);
      const retryFailed = jest
        .spyOn(worker.get(EmailRetryService), 'retryFailed')
        .mockRejectedValue(new TimeoutError(3_000));
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

      await expect(sweep.sweep()).resolves.toEqual({ taken: 2, queued: 0 });

      expect(retryFailed).toHaveBeenCalledTimes(1);
    });

    it('drains a backlog batch after batch', async () => {
      for (let index = 0; index < 3; index++) await placeOrphan(undefined, index === 0);

      await sweep.drain(2);

      expect(await emailJobs()).toBe(3);
    });

    it('stops between batches on shutdown instead of draining the whole backlog', async () => {
      for (let index = 0; index < 5; index++) await placeOrphan(undefined, index === 0);
      const stopping = await createWorker();
      const stoppingSweep = stopping.get(EmailSweep);
      const retry = stopping.get(EmailRetryService);
      const realRetry = retry.retryFailed.bind(retry);
      let firstBatchStarted!: () => void;
      const batchRunning = new Promise<void>((resolve) => (firstBatchStarted = resolve));
      let letBatchFinish!: () => void;
      const gate = new Promise<void>((resolve) => (letBatchFinish = resolve));
      jest.spyOn(retry, 'retryFailed').mockImplementation(async (orderId) => {
        firstBatchStarted();
        await gate;
        return realRetry(orderId);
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

      // The batch of 2 in flight was finished; 3 emails wait for the next worker.
      expect(await emailJobs()).toBe(2);
    });

    it('sweeps by itself: an email whose event and job were lost is sent with no further call', async () => {
      const orderId = await placeOrphan();
      const started = await createTestWorker({
        start: true,
        customize: (builder) =>
          builder
            .overrideProvider(MAILER)
            .useValue(mailer)
            .overrideProvider(ENV)
            .useValue({ ...loadEnv(), EMAIL_SWEEP_SECONDS: 1 }),
      });
      others.push(started);

      await waitForStatus(orderId, 'sent');

      expect(mailer.sent).toHaveLength(1);
    });
  });
});
