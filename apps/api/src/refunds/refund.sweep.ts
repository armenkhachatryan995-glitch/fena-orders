import { Inject, Injectable } from '@nestjs/common';
import { asStack } from '../common/as-stack';
import { drainOldestFirst, type OldestFirstSweep, sweepBatch } from '../common/drain-oldest-first';
import { PollingHost } from '../common/polling-host';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { RefundProcessingService } from './refund-processing.service';

const BATCH_SIZE = 100;
/**
 * Age at which the sweep completes a refund that is still pending: well above
 * what the refund job needs when all is well (5 attempts of
 * REFUND_SIMULATED_DELAY_MS each, plus 1+2+4+8 s of backoff between them), so
 * that the sweep only acts when the job is lost or has given up.
 */
export const REFUND_SWEEP_AFTER_SECONDS = 120;

/**
 * Safety net for the refund job. The outbox guarantees that the job reaches
 * Redis, and no further: if the job is then lost (Redis wiped) or gives up
 * (5 attempts are over in about 15 seconds, less than a short database
 * outage), nothing in Redis will ever run again, because the failed job
 * keeps the id `refund-<orderId>`. Without this sweep the order would stay
 * `refund_pending` forever. Same shape as ExpirySweep, for the same reason.
 */
@Injectable()
export class RefundSweep extends PollingHost {
  /**
   * Refunds that have been pending for longer than
   * `REFUND_SWEEP_AFTER_SECONDS`, longest pending first. The age is judged on
   * the database clock (ONE CLOCK, see orders/payment-deadline.ts).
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
   */
  private readonly refunds: OldestFirstSweep = {
    select: (batchSize, skipped) =>
      this.prisma.$queryRaw<{ orderId: string }[]>`
        SELECT "orderId" FROM "Refund"
        WHERE "status" = 'pending'
          AND "requestedAt" <= now() - ${REFUND_SWEEP_AFTER_SECONDS}::int * interval '1 second'
          AND "orderId" <> ALL(${skipped}::text[])
        ORDER BY "requestedAt"
        LIMIT ${batchSize}`.then((rows) => rows.map(({ orderId }) => orderId)),
    handle: async (orderId) => (await this.processing.complete(orderId)) === 'completed',
    // This includes the broken state `complete` refuses to hide: it is
    // reported on every sweep until someone has looked at it.
    onError: (orderId, error) =>
      this.logger.error(`Refund of order ${orderId} could not be completed`, asStack(error)),
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly processing: RefundProcessingService,
    @Inject(ENV) env: Env,
  ) {
    super(RefundSweep.name, env.REFUND_SWEEP_SECONDS * 1_000, 'Refund sweep failed');
  }

  /**
   * Completes one batch and reports how many refunds it found and how many
   * of those it completed itself. `skipped`: as in `ExpirySweep.sweep`.
   */
  async sweep(batchSize = BATCH_SIZE, skipped: string[] = []) {
    const { selected, handled } = await sweepBatch(this.refunds, batchSize, skipped);
    return { selected, completed: handled };
  }

  /** One poll: batch after batch until the backlog is gone (see drainOldestFirst). */
  async drain(batchSize = BATCH_SIZE): Promise<void> {
    await drainOldestFirst(this.refunds, batchSize, () => this.stopping);
  }
}
