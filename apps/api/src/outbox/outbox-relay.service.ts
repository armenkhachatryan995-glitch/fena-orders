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
/** Room for a batch of enqueues; a tick that takes longer is rolled back and retried. */
const TICK_TIMEOUT_MS = 15_000;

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
        for (const row of rows) {
          if (await this.publish(row, now)) published.push(row.id);
        }
        if (published.length > 0) {
          await tx.$executeRaw`
            UPDATE "OutboxEvent" SET "publishedAt" = now()
            WHERE "id" IN (${Prisma.join(published)})`;
        }
        return published.length;
      },
      { ...WRITE_TRANSACTION_OPTIONS, timeout: TICK_TIMEOUT_MS },
    );
  }

  /** One poll: ticks until a batch comes back short, so a backlog drains at once. */
  private async drain(): Promise<void> {
    while ((await this.tick()) === BATCH_SIZE);
  }

  private async publish(row: OutboxRow, now: Date): Promise<boolean> {
    const route = routeOutboxEvent(row, this.routeConfig, now);
    if (!route) {
      this.logger.error(
        `Outbox event ${row.id} of type "${row.type}" has no route; left unpublished`,
      );
      return false;
    }
    try {
      await this.queues[route.queue].add(route.name, route.data, route.options);
      return true;
    } catch (error) {
      this.logger.error(`Outbox event ${row.id} could not be enqueued`, asStack(error));
      return false;
    }
  }
}

function asStack(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
