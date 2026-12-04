import { InjectQueue } from '@nestjs/bullmq';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Queue } from 'bullmq';
import { PollingLoop } from '../common/polling-loop';
import { ENV, type Env } from '../config/config.module';
import { databaseNow } from '../orders/payment-deadline';
import { PrismaService } from '../prisma/prisma.service';
import { WRITE_TRANSACTION_OPTIONS } from '../prisma/write-transaction';
import { QUEUE, type QueueName } from '../queues/queue-names';
import { type RouteConfig, routeOutboxEvent } from './outbox-routes';

interface OutboxRow {
  id: string;
  type: string;
  payload: unknown;
}

const BATCH_SIZE = 50;
/**
 * What a tick's transaction may take on top of its wait for Redis: claiming
 * the rows and marking them. The transaction timeout is the publish budget
 * plus this, so the budget always runs out first and the rows that were
 * enqueued are still marked instead of rolled back.
 */
const TICK_DATABASE_ROOM_MS = 10_000;

type PublishResult = 'published' | 'failed' | 'timed_out';

class PublishTimeoutError extends Error {}

/**
 * Moves outbox rows to the queues. Runs in the worker process only.
 *
 * Delivery is at least once: a row is marked published in the transaction
 * that claimed it, after its job was added. If the process dies in between,
 * the row is published again; the fixed job id makes the second add a no-op.
 */
@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private readonly queues: Record<QueueName, Queue>;
  private readonly routeConfig: RouteConfig;
  private readonly publishTimeoutMs: number;
  private readonly loop: PollingLoop;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) env: Env,
    @InjectQueue(QUEUE.orderExpiry) orderExpiry: Queue,
    @InjectQueue(QUEUE.email) email: Queue,
    @InjectQueue(QUEUE.refund) refund: Queue,
  ) {
    this.queues = {
      [QUEUE.orderExpiry]: orderExpiry,
      [QUEUE.email]: email,
      [QUEUE.refund]: refund,
    };
    this.routeConfig = {
      emailMaxAttempts: env.EMAIL_MAX_ATTEMPTS,
      emailBackoffMs: env.EMAIL_BACKOFF_MS,
    };
    this.publishTimeoutMs = env.OUTBOX_PUBLISH_TIMEOUT_MS;
    this.loop = new PollingLoop(
      () => this.drain(),
      env.OUTBOX_POLL_MS,
      (error) => this.logger.error('Outbox relay tick failed', asStack(error)),
    );
  }

  onApplicationBootstrap(): void {
    this.loop.start();
  }

  /** First shutdown phase: stop polling and let the tick in flight commit. */
  async onModuleDestroy(): Promise<void> {
    await this.loop.stop();
  }

  /**
   * Publishes one batch of unpublished rows, oldest first, and returns how
   * many it published. Safe to run on several workers at once: `FOR UPDATE
   * SKIP LOCKED` gives each relay rows no other relay is holding, and never
   * makes one wait for another. A row whose enqueue fails, or that has no
   * route, stays unpublished and does not hold back the rest of the batch.
   *
   * Bounded in time. While Redis is down `queue.add` neither resolves nor
   * rejects: the connection has `maxRetriesPerRequest: null` (BullMQ workers
   * need it) and ioredis keeps the command in its offline queue. Unbounded,
   * the tick would wait for as long as the outage lasts, and so would
   * `PollingLoop.stop()` and with it SIGTERM. So one batch gets one budget,
   * `OUTBOX_PUBLISH_TIMEOUT_MS`, for all its enqueues. When it runs out the
   * rows enqueued so far are marked and the rest stay unpublished for the
   * next tick; they are not tried, since each would only wait in turn.
   */
  async tick(batchSize = BATCH_SIZE): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT "id", "type", "payload" FROM "OutboxEvent"
          WHERE "publishedAt" IS NULL
          ORDER BY "createdAt"
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED`;

        if (rows.length === 0) return 0;

        // One clock: delays are measured from the database's "now" (the start
        // of this transaction), not from this worker's clock. A job is added
        // a few milliseconds after that moment and so wakes that much late,
        // which is harmless: the deadline itself is enforced in the database.
        const now = await databaseNow(tx);
        const published: string[] = [];
        // `performance.now()`: a duration on this process, so a monotonic
        // clock that no wall-clock correction can stretch or shrink.
        const budgetEndsAt = performance.now() + this.publishTimeoutMs;
        for (const row of rows) {
          const result = await this.publish(row, now, budgetEndsAt - performance.now());
          if (result === 'published') published.push(row.id);
          if (result === 'timed_out') break;
        }
        if (published.length > 0) {
          await tx.$executeRaw`
            UPDATE "OutboxEvent" SET "publishedAt" = now()
            WHERE "id" IN (${Prisma.join(published)})`;
        }
        return published.length;
      },
      {
        ...WRITE_TRANSACTION_OPTIONS,
        timeout: this.publishTimeoutMs + TICK_DATABASE_ROOM_MS,
      },
    );
  }

  /** One poll: ticks until a batch comes back short, so a backlog drains at once. */
  private async drain(): Promise<void> {
    while ((await this.tick()) === BATCH_SIZE);
  }

  private async publish(row: OutboxRow, now: Date, budgetMs: number): Promise<PublishResult> {
    const route = routeOutboxEvent(row, this.routeConfig, now);
    if (!route) {
      this.logger.error(
        `Outbox event ${row.id} of type "${row.type}" has no route; left unpublished`,
      );
      return 'failed';
    }
    try {
      await withTimeout(
        this.queues[route.queue].add(route.name, route.data, route.options),
        budgetMs,
      );
      return 'published';
    } catch (error) {
      if (error instanceof PublishTimeoutError) {
        this.logger.error(
          `Redis did not take outbox event ${row.id} within ${this.publishTimeoutMs} ms; ` +
            'this batch stops here and its unpublished rows are retried on the next tick',
        );
        return 'timed_out';
      }
      this.logger.error(`Outbox event ${row.id} could not be enqueued`, asStack(error));
      return 'failed';
    }
  }
}

/**
 * Settles like `work`, or rejects with `PublishTimeoutError` after
 * `milliseconds` (at once when none are left). An abandoned `add` is not
 * cancelled: ioredis may still send it when Redis returns. That is harmless,
 * because the row stays unpublished and its second add has the same job id.
 */
function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PublishTimeoutError()), Math.max(0, milliseconds));
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function asStack(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
