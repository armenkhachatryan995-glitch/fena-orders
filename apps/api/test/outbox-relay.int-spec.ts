import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import type { Queue } from 'bullmq';
import { ENV } from '../src/config/config.module';
import { loadEnv } from '../src/config/env';
import { OutboxRelayService } from '../src/outbox/outbox-relay.service';
import { QUEUE } from '../src/queues/queue-names';
import { restoreAppClock, shiftAppClock } from './helpers/clock';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { closeQueues, resetQueues, testQueues, waitFor } from './helpers/queues';
import { trackTimers } from './helpers/timers';
import { createTestWorker } from './helpers/worker';

/**
 * The relay against real Postgres and Redis. The worker is built but not
 * started, so nothing polls in the background: every `tick()` is the test's.
 */
describe('outbox relay', () => {
  let worker: TestingModule;
  let relay: OutboxRelayService;
  let expiryQueue: Queue;
  let orderCounter = 0;

  beforeAll(async () => {
    worker = await createTestWorker();
    relay = worker.get(OutboxRelayService);
    expiryQueue = worker.get<Queue>(getQueueToken(QUEUE.orderExpiry));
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
    await closeQueues();
    await closeDb();
  });

  const newOrderId = () => `00000000-0000-4000-8000-${String(++orderCounter).padStart(12, '0')}`;

  /** Inserts `order.created` events, oldest first, and returns their order ids. */
  const addCreatedEvents = async (count: number): Promise<string[]> => {
    const orderIds = Array.from({ length: count }, newOrderId);
    // Both times on the database clock: the relay measures the delay on it.
    const expiresAt = (await dbNow(600_000)).toISOString();
    const base = (await dbNow(-count * 1_000)).getTime();
    await db.outboxEvent.createMany({
      data: orderIds.map((orderId, index) => ({
        type: 'order.created',
        payload: { orderId, expiresAt },
        createdAt: new Date(base + index * 1_000),
      })),
    });
    return orderIds;
  };
  const unpublished = () => db.outboxEvent.count({ where: { publishedAt: null } });
  const eventOf = (orderId?: string) =>
    db.outboxEvent.findFirstOrThrow({ where: { payload: { path: ['orderId'], equals: orderId } } });
  const jobCount = () => testQueues()[QUEUE.orderExpiry].getJobCountByTypes('delayed', 'waiting');

  it('turns an unpublished order.created row into a delayed expiry job', async () => {
    const [orderId] = await addCreatedEvents(1);

    await expect(relay.tick()).resolves.toBe(1);

    const job = await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`);
    expect(job).toBeDefined();
    expect(await job?.getState()).toBe('delayed');
    expect(job?.data).toMatchObject({ orderId });
    expect(job?.opts).toMatchObject({ attempts: 5, backoff: { type: 'exponential', delay: 1000 } });
    expect(job?.opts.delay).toBeGreaterThan(590_000);
    expect(job?.opts.delay).toBeLessThanOrEqual(600_000);
    // Module defaults: finished jobs are trimmed after a day, failed jobs
    // after a week, so that Redis (noeviction) cannot fill up with them.
    expect(job?.opts).toMatchObject({
      removeOnComplete: { age: 86_400, count: 1_000 },
      removeOnFail: { age: 604_800, count: 10_000 },
    });

    const row = await db.outboxEvent.findFirstOrThrow();
    expect(row.publishedAt).toBeInstanceOf(Date);
  });

  it.each([
    ['ahead', 3_600_000],
    ['behind', -3_600_000],
  ])(
    'measures the delay on the database clock when the worker clock is an hour %s',
    async (_label, offset) => {
      const [orderId] = await addCreatedEvents(1);
      shiftAppClock(offset);

      await expect(relay.tick()).resolves.toBe(1);

      const job = await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`);
      expect(job?.opts.delay).toBeGreaterThan(590_000);
      expect(job?.opts.delay).toBeLessThanOrEqual(600_000);
    },
  );

  it('routes order.paid and refund.requested to their queues', async () => {
    const orderId = newOrderId();
    await db.outboxEvent.createMany({
      data: [
        { type: 'order.paid', payload: { orderId } },
        { type: 'refund.requested', payload: { orderId } },
      ],
    });

    await expect(relay.tick()).resolves.toBe(2);

    // No processor yet: the jobs wait in their queues.
    const email = await testQueues()[QUEUE.email].getJob(`email-${orderId}`);
    expect(email?.opts).toMatchObject({ attempts: 3, backoff: { type: 'exponential', delay: 0 } });
    expect(await email?.getState()).toBe('waiting');
    const refund = await testQueues()[QUEUE.refund].getJob(`refund-${orderId}`);
    expect(await refund?.getState()).toBe('waiting');
  });

  it('publishes nothing new on a second tick', async () => {
    await addCreatedEvents(1);

    await relay.tick();
    await expect(relay.tick()).resolves.toBe(0);

    expect(await jobCount()).toBe(1);
  });

  it('adds one job when the same event is published twice', async () => {
    const [orderId] = await addCreatedEvents(1);
    await relay.tick();
    // The relay crashed after adding the job and before marking the row.
    await db.outboxEvent.updateMany({ data: { publishedAt: null } });

    await expect(relay.tick()).resolves.toBe(1);

    expect(await jobCount()).toBe(1);
    expect(await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`)).toBeDefined();
  });

  it('gives two relays whose ticks overlap different rows: 100 rows, each published once', async () => {
    const secondWorker = await createTestWorker();
    try {
      const secondRelay = secondWorker.get(OutboxRelayService);
      const realAdd = expiryQueue.add.bind(expiryQueue);
      let firstHoldsItsBatch!: () => void;
      const firstHolding = new Promise<void>((resolve) => (firstHoldsItsBatch = resolve));
      let letFirstGo!: () => void;
      const gate = new Promise<void>((resolve) => (letFirstGo = resolve));
      const adds = [
        jest.spyOn(expiryQueue, 'add').mockImplementation(async (name, data, opts) => {
          firstHoldsItsBatch();
          await gate;
          return realAdd(name, data, opts);
        }),
        jest.spyOn(secondWorker.get<Queue>(getQueueToken(QUEUE.orderExpiry)), 'add'),
      ];
      const orderIds = await addCreatedEvents(100);

      // The first relay is stopped in the middle of its tick: its transaction
      // is open and holds the 50 oldest rows. The overlap is certain, not likely.
      const first = relay.tick();
      await firstHolding;
      // SKIP LOCKED: the second relay neither waits for those rows (a plain
      // FOR UPDATE would hang here) nor takes them; it gets the other 50.
      await expect(secondRelay.tick()).resolves.toBe(50);
      letFirstGo();
      await expect(first).resolves.toBe(50);

      expect(await unpublished()).toBe(0);
      const addedIds = adds.map((add) => add.mock.calls.map(([, , opts]) => opts?.jobId));
      expect(addedIds[0]).toEqual(orderIds.slice(0, 50).map((id) => `expire-${id}`));
      expect(addedIds[1]).toEqual(orderIds.slice(50).map((id) => `expire-${id}`));
      expect(await jobCount()).toBe(100);
    } finally {
      await secondWorker.close();
    }
  });

  it('skips rows another relay holds instead of waiting for them', async () => {
    const orderIds = await addCreatedEvents(6);
    const held = orderIds.slice(0, 2).map((id) => `expire-${id}`);

    // Another relay is in the middle of its tick: it holds the 2 oldest rows.
    const publishedMeanwhile = await db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>(Prisma.sql`
        SELECT "id" FROM "OutboxEvent" ORDER BY "createdAt" LIMIT 2 FOR UPDATE`);
      expect(locked).toHaveLength(2);
      // Returns while the rows are still locked: it did not wait for them.
      return relay.tick();
    });

    expect(publishedMeanwhile).toBe(4);
    expect(await unpublished()).toBe(2);
    for (const jobId of held) {
      expect(await testQueues()[QUEUE.orderExpiry].getJob(jobId)).toBeUndefined();
    }
    // Released (that relay failed): the next tick delivers them.
    await expect(relay.tick()).resolves.toBe(2);
    expect(await jobCount()).toBe(6);
  });

  it('leaves a row unpublished when its enqueue fails and publishes the rest', async () => {
    const [first, second, third] = await addCreatedEvents(3);
    const realAdd = expiryQueue.add.bind(expiryQueue);
    jest
      .spyOn(expiryQueue, 'add')
      .mockImplementation((name, data, opts) =>
        opts?.jobId === `expire-${second}`
          ? Promise.reject(new Error('Redis said no'))
          : realAdd(name, data, opts),
      );

    await expect(relay.tick()).resolves.toBe(2);

    const pending = await db.outboxEvent.findMany({ where: { publishedAt: null } });
    expect(pending.map(({ payload }) => (payload as { orderId: string }).orderId)).toEqual([
      second,
    ]);
    for (const orderId of [first, third]) {
      expect(await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`)).toBeDefined();
    }
    // Recorded for whoever investigates, but not a dead letter: it is retried.
    expect(await eventOf(second)).toMatchObject({
      attempts: 1,
      lastError: 'Redis said no',
      failedAt: null,
    });
    expect(await eventOf(first)).toMatchObject({ attempts: 0, lastError: null });

    // Redis is back: the next tick picks the row up.
    jest.restoreAllMocks();
    await expect(relay.tick()).resolves.toBe(1);
    expect(await unpublished()).toBe(0);
    expect(await jobCount()).toBe(3);
  });

  it('keeps retrying a row however often its enqueue fails: a Redis outage is not poison', async () => {
    const [orderId] = await addCreatedEvents(1);
    jest.spyOn(expiryQueue, 'add').mockRejectedValue(new Error('READONLY replica'));

    for (let attempt = 0; attempt < 30; attempt++) {
      await expect(relay.tick()).resolves.toBe(0);
    }
    expect(await eventOf(orderId)).toMatchObject({ attempts: 30, failedAt: null });

    jest.restoreAllMocks();
    await expect(relay.tick()).resolves.toBe(1);
    expect(await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`)).toBeDefined();
  });

  describe('when Redis does not answer', () => {
    /** Far above OUTBOX_PUBLISH_TIMEOUT_MS (1 s in tests), far below "hangs". */
    const BOUND_MS = 5_000;
    /** Fails instead of hanging the whole run when `work` never settles. */
    const within = <T>(work: Promise<T>, what: string): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${what} did not settle within ${BOUND_MS} ms`)),
          BOUND_MS,
        );
      });
      return Promise.race([work, late]).finally(() => clearTimeout(timer));
    };
    const never = () => new Promise<never>(() => undefined);

    it('gives up on an enqueue that never returns and delivers on a later tick', async () => {
      await addCreatedEvents(3);
      // What ioredis does while Redis is down: the command waits in its
      // offline queue, so `add` neither resolves nor rejects.
      const add = jest.spyOn(expiryQueue, 'add').mockImplementation(never);

      await expect(within(relay.tick(), 'the tick')).resolves.toBe(0);

      // The rows behind the first one were not tried: each would have waited too.
      expect(add).toHaveBeenCalledTimes(1);
      expect(await unpublished()).toBe(3);
      expect(await db.outboxEvent.count({ where: { failedAt: { not: null } } })).toBe(0);

      // Redis is back.
      jest.restoreAllMocks();
      await expect(relay.tick()).resolves.toBe(3);
      expect(await unpublished()).toBe(0);
      expect(await jobCount()).toBe(3);
    });

    it('still marks the rows it had already enqueued when a later one hangs', async () => {
      const [first, second, third] = await addCreatedEvents(3);
      const realAdd = expiryQueue.add.bind(expiryQueue);
      const add = jest
        .spyOn(expiryQueue, 'add')
        .mockImplementation((name, data, opts) =>
          opts?.jobId === `expire-${first}` ? realAdd(name, data, opts) : never(),
        );

      await expect(within(relay.tick(), 'the tick')).resolves.toBe(1);

      expect(add).toHaveBeenCalledTimes(2);
      const pending = await db.outboxEvent.findMany({
        where: { publishedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      expect(pending.map(({ payload }) => (payload as { orderId: string }).orderId)).toEqual([
        second,
        third,
      ]);
      expect(await jobCount()).toBe(1);
    });

    it('returns from a tick and shuts down while Redis is really unreachable', async () => {
      // Nothing listens on port 1: a real ioredis connection that keeps retrying.
      const offline = await createTestWorker({
        customize: (builder) =>
          builder
            .overrideProvider(ENV)
            .useValue({ ...loadEnv(), REDIS_URL: 'redis://127.0.0.1:1' }),
      });
      let closed = false;
      try {
        await addCreatedEvents(2);

        await expect(within(offline.get(OutboxRelayService).tick(), 'the tick')).resolves.toBe(0);
        expect(await unpublished()).toBe(2);

        await within(offline.close(), 'the shutdown');
        closed = true;
      } finally {
        if (!closed) void offline.close();
      }
      // The outage is over (the usual worker reaches Redis): nothing was lost.
      await expect(relay.tick()).resolves.toBe(2);
    });

    it('shuts the started worker down while its tick is waiting for Redis', async () => {
      const started = await createTestWorker({ start: true });
      let closed = false;
      try {
        const queue = started.get<Queue>(getQueueToken(QUEUE.orderExpiry));
        let enqueueStarted!: () => void;
        const enqueueing = new Promise<void>((resolve) => (enqueueStarted = resolve));
        jest.spyOn(queue, 'add').mockImplementation(() => {
          enqueueStarted();
          return never();
        });
        await addCreatedEvents(1);
        await enqueueing;

        await within(started.close(), 'the shutdown'); // SIGTERM during the outage
        closed = true;

        expect(await unpublished()).toBe(1);
      } finally {
        if (!closed) void started.close();
      }
    });
  });

  it('dead-letters an event it cannot route, once, and publishes the rest of the batch', async () => {
    await db.outboxEvent.createMany({
      data: [
        { type: 'order.teleported', payload: { orderId: newOrderId() }, createdAt: new Date(0) },
        { type: 'order.created', payload: { orderId: 'no-deadline' }, createdAt: new Date(1) },
      ],
    });
    await addCreatedEvents(2);
    const logged = jest.spyOn(Logger.prototype, 'error');

    await expect(relay.tick()).resolves.toBe(2);

    const deadLetters = await db.outboxEvent.findMany({
      where: { failedAt: { not: null } },
      orderBy: { createdAt: 'asc' },
    });
    expect(deadLetters.map(({ type }) => type)).toEqual(['order.teleported', 'order.created']);
    for (const row of deadLetters) {
      expect(row.publishedAt).toBeNull();
      expect(row.lastError).toMatch(/no route/i);
    }
    expect(await jobCount()).toBe(2);

    // Never picked up, and so never logged, again.
    await expect(relay.tick()).resolves.toBe(0);
    expect(logged).toHaveBeenCalledTimes(2);
  });

  it('delivers a valid row that is behind a full batch of unroutable rows', async () => {
    const batchSize = 5;
    const [orderId] = await addCreatedEvents(1);
    // A whole batch of poison, all of it older than the valid row.
    await db.outboxEvent.createMany({
      data: Array.from({ length: batchSize }, (_, index) => ({
        type: 'order.teleported',
        payload: {},
        createdAt: new Date(index),
      })),
    });

    await relay.tick(batchSize);
    await relay.tick(batchSize);

    expect(await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`)).toBeDefined();
    expect((await eventOf(orderId)).publishedAt).toBeInstanceOf(Date);
    expect(await db.outboxEvent.count({ where: { failedAt: { not: null } } })).toBe(batchSize);
  });

  describe('started worker', () => {
    it('polls on its own and delivers a new row within a few intervals', async () => {
      const started = await createTestWorker({ start: true });
      try {
        const [orderId] = await addCreatedEvents(1);

        // OUTBOX_POLL_MS is 100 in the test environment.
        await waitFor(
          async () =>
            (await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`)) ?? undefined,
          5_000,
          'the relay to publish the event',
        );
        await waitFor(
          async () => ((await unpublished()) === 0 ? true : undefined),
          5_000,
          'the row',
        );
      } finally {
        await started.close();
      }
    });

    it('lets the tick in flight finish when the worker shuts down', async () => {
      const started = await createTestWorker({ start: true });
      let closed = false;
      try {
        const queue = started.get<Queue>(getQueueToken(QUEUE.orderExpiry));
        const realAdd = queue.add.bind(queue);
        let enqueueStarted!: () => void;
        const enqueueing = new Promise<void>((resolve) => (enqueueStarted = resolve));
        jest.spyOn(queue, 'add').mockImplementation(async (name, data, opts) => {
          enqueueStarted();
          await new Promise((resolve) => setTimeout(resolve, 500)); // a slow Redis
          return realAdd(name, data, opts);
        });
        const [orderId] = await addCreatedEvents(1);
        await enqueueing;

        await started.close(); // SIGTERM arrives in the middle of the tick
        closed = true;

        expect(await testQueues()[QUEUE.orderExpiry].getJob(`expire-${orderId}`)).toBeDefined();
        expect(await unpublished()).toBe(0);
      } finally {
        if (!closed) await started.close();
      }
    });

    it('stops between batches on shutdown instead of draining the whole backlog', async () => {
      const started = await createTestWorker({ start: true });
      let closed = false;
      try {
        const startedRelay = started.get(OutboxRelayService);
        const queue = started.get<Queue>(getQueueToken(QUEUE.orderExpiry));
        const realAdd = queue.add.bind(queue);
        let firstAddStarted!: () => void;
        const firstAdd = new Promise<void>((resolve) => (firstAddStarted = resolve));
        let letBatchFinish!: () => void;
        const gate = new Promise<void>((resolve) => (letBatchFinish = resolve));
        jest.spyOn(queue, 'add').mockImplementation(async (name, data, opts) => {
          firstAddStarted();
          await gate;
          return realAdd(name, data, opts);
        });
        // The first batch is held until the relay has been told to stop, so
        // it is certain that the stop arrives while a backlog is left.
        const realDestroy = startedRelay.onModuleDestroy.bind(startedRelay);
        jest.spyOn(startedRelay, 'onModuleDestroy').mockImplementation(() => {
          const stopped = realDestroy();
          letBatchFinish();
          return stopped;
        });
        await addCreatedEvents(120); // batches of 50
        await firstAdd;

        await started.close();
        closed = true;

        // The batch in flight was finished; the other 70 rows wait for the next worker.
        expect(await unpublished()).toBe(70);
      } finally {
        if (!closed) await started.close();
      }
    });

    it('leaves no timer behind after shutdown, so nothing polls any more', async () => {
      const timers = trackTimers();
      try {
        const started = await createTestWorker({ start: true });
        expect(timers.alive()).toBeGreaterThan(0); // at least the relay's interval
        await started.close();

        await waitFor(
          async () => (timers.alive() === 0 ? true : undefined),
          5_000,
          'every timer of the stopped worker to end',
        );
      } finally {
        timers.stop();
      }
      // And indeed: a row added now is left alone.
      await addCreatedEvents(1);
      expect(await unpublished()).toBe(1);
    });
  });
});
