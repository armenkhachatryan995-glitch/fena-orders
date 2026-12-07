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
import { RefundProcessingService } from './refund-processing.service';

const BATCH_SIZE = 100;
/** Most refunds one poll steps over after they failed; see ExpirySweep. */
const MAX_SKIPPED_PER_POLL = 1_000;

export interface RefundSweepResult {
  /** Stale pending refunds this sweep found, at most the batch size. */
  selected: number;
  /** How many of them this sweep completed itself. */
  completed: number;
}

/**
 * Safety net for the refund job. The outbox guarantees that the job reaches
 * Redis, and no further: if the job is then lost (Redis wiped) or gives up
 * (5 attempts are over in about 15 seconds, less than a short database
 * outage), nothing in Redis will ever run again, because the failed job
 * keeps the id `refund-<orderId>`. Without this sweep the order would stay
 * `refund_pending` forever. Same shape as ExpirySweep, for the same reason.
 */
@Injectable()
export class RefundSweep implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RefundSweep.name);
  private readonly loop: PollingLoop;

  constructor(
    private readonly prisma: PrismaService,
    private readonly refunds: RefundProcessingService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.loop = new PollingLoop(
      () => this.drain(),
      env.REFUND_SWEEP_SECONDS * 1_000,
      (error) => this.logger.error('Refund sweep failed', asStack(error)),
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
   * Completes one batch of refunds that have been pending for longer than
   * `REFUND_SWEEP_AFTER_SECONDS`, longest pending first, and reports how many
   * it found and how many of those it completed. The age is judged on the
   * database clock (ONE CLOCK, see orders/payment-deadline.ts).
   *
   * The threshold keeps the sweep out of the job's way: a refund that young
   * is still being worked on. It is not what makes the sweep safe, though.
   * Selecting a refund claims nothing; `complete` decides with a conditional
   * UPDATE and lets one caller win, so the sweep may run on several workers
   * and next to a job that is late, and the stock still goes back once.
   *
   * `complete` is called directly, without the job's simulated provider
   * delay: that wait stands in for a call which a real sweep would make too,
   * with the refund id as idempotency key, and waiting it out for every
   * refund of a batch would only slow the recovery down.
   *
   * `skipped`: refunds that failed earlier in the same poll, as in
   * `ExpirySweep.sweep`; this batch adds its own failures.
   */
  async sweep(batchSize = BATCH_SIZE, skipped: string[] = []): Promise<RefundSweepResult> {
    const stale = await this.prisma.$queryRaw<{ orderId: string }[]>`
      SELECT "orderId" FROM "Refund"
      WHERE "status" = 'pending'
        AND "requestedAt" <= now() - ${this.env.REFUND_SWEEP_AFTER_SECONDS}::int * interval '1 second'
        AND "orderId" <> ALL(${skipped}::text[])
      ORDER BY "requestedAt"
      LIMIT ${batchSize}`;

    let completed = 0;
    for (const { orderId } of stale) {
      try {
        if ((await this.refunds.complete(orderId)) === 'completed') completed++;
      } catch (error) {
        // One bad refund must not keep the others pending. This includes the
        // broken state `complete` refuses to hide: it is reported on every
        // sweep until someone has looked at it.
        this.logger.error(`Refund of order ${orderId} could not be completed`, asStack(error));
        skipped.push(orderId);
      }
    }
    return { selected: stale.length, completed };
  }

  /**
   * One poll: sweeps batch after batch so that a backlog drains at once.
   * The rules are those of `ExpirySweep.drain`: go on while the batch was
   * full (counting refunds found, not refunds this sweeper completed), step
   * over refunds that failed in this poll, stop when a batch brought neither
   * progress nor a new failure, and stop between batches when the worker is
   * shutting down.
   */
  async drain(batchSize = BATCH_SIZE): Promise<void> {
    const skipped: string[] = [];
    while (!this.loop.stopping && skipped.length < MAX_SKIPPED_PER_POLL) {
      const failedBefore = skipped.length;
      const { selected, completed } = await this.sweep(batchSize, skipped);
      if (selected < batchSize) return;
      if (completed === 0 && skipped.length === failedBefore) return;
    }
  }
}
