import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { asStack } from '../common/as-stack';
import { PollingLoop } from '../common/polling-loop';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { ExpiryService } from './expiry.service';

const BATCH_SIZE = 100;
/**
 * Most orders one poll steps over after they failed. Past it the poll ends:
 * that many failing orders mean something is broken, not one bad row.
 */
const MAX_SKIPPED_PER_POLL = 1_000;

export interface SweepResult {
  /** Overdue pending orders this sweep found, at most the batch size. */
  selected: number;
  /** How many of them this sweep expired itself. */
  expired: number;
}

/**
 * Safety net for the delayed expiry job. If a job is lost (Redis wiped, an
 * outbox row deleted, retries used up), the order would stay pending forever
 * and keep its stock. The sweep finds overdue orders in the database itself.
 */
@Injectable()
export class ExpirySweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ExpirySweep.name);
  private readonly loop: PollingLoop;

  constructor(
    private readonly prisma: PrismaService,
    private readonly expiry: ExpiryService,
    @Inject(ENV) env: Env,
  ) {
    this.loop = new PollingLoop(
      () => this.drain(),
      env.EXPIRY_SWEEP_SECONDS * 1_000,
      (error) => this.logger.error('Expiry sweep failed', asStack(error)),
    );
  }

  onApplicationBootstrap(): void {
    this.loop.start();
  }

  /** First shutdown phase: stop sweeping and let the sweep in flight finish. */
  async onModuleDestroy(): Promise<void> {
    await this.loop.stop();
  }

  /**
   * Expires one batch of overdue pending orders, longest overdue first, and
   * reports how many it found and how many of those it expired. "Overdue" is
   * judged on the database clock. Safe on several workers and next to the
   * delayed jobs: selecting an order claims nothing, `expireOrder` decides,
   * and it lets one caller win.
   *
   * `skipped`: orders that failed earlier in the same poll. They are left out,
   * and this batch adds its own failures, so that the oldest orders, if they
   * always fail, cannot hide the newer ones behind them (see `drain`).
   */
  async sweep(batchSize = BATCH_SIZE, skipped: string[] = []): Promise<SweepResult> {
    const overdue = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Order"
      WHERE "paymentStatus" = 'pending' AND "expiresAt" <= now()
        AND "id" <> ALL(${skipped}::text[])
      ORDER BY "expiresAt"
      LIMIT ${batchSize}`;

    let expired = 0;
    for (const { id } of overdue) {
      try {
        if ((await this.expiry.expireOrder(id)).outcome === 'expired') expired++;
      } catch (error) {
        // One bad order must not keep the others pending; the next poll retries it.
        this.logger.error(`Order ${id} could not be expired`, asStack(error));
        skipped.push(id);
      }
    }
    return { selected: overdue.length, expired };
  }

  /**
   * One poll: sweeps batch after batch so that a backlog drains at once.
   *
   * It goes on while the batch was full, which means there may be more.
   * "Full" counts the orders found, not the orders this sweeper expired:
   * with two workers sweeping at once each expires only part of a batch, and
   * counting those would make both stop with the backlog still there.
   * An order that fails is not selected again in the same poll: oldest
   * first, a full batch of orders that always fail would otherwise be the
   * whole selection every time, and every newer order would wait behind it
   * for ever. The next poll tries them all again.
   * It stops when a batch brought no progress and no new failure (another
   * sweeper took them all), because repeating that at once would only spin,
   * and after MAX_SKIPPED_PER_POLL failures. And it stops between batches
   * when the worker is shutting down: SIGTERM waits for one batch, not for
   * the backlog.
   */
  async drain(batchSize = BATCH_SIZE): Promise<void> {
    const skipped: string[] = [];
    while (!this.loop.stopping && skipped.length < MAX_SKIPPED_PER_POLL) {
      const failedBefore = skipped.length;
      const { selected, expired } = await this.sweep(batchSize, skipped);
      if (selected < batchSize) return;
      if (expired === 0 && skipped.length === failedBefore) return;
    }
  }
}
