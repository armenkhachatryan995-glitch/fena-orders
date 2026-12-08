import { Inject, Injectable } from '@nestjs/common';
import { asStack } from '../common/as-stack';
import { drainOldestFirst, type OldestFirstSweep, sweepBatch } from '../common/drain-oldest-first';
import { PollingHost } from '../common/polling-host';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { ExpiryService } from './expiry.service';

const BATCH_SIZE = 100;

/**
 * Safety net for the delayed expiry job. If a job is lost (Redis wiped, an
 * outbox row deleted, retries used up), the order would stay pending forever
 * and keep its stock. The sweep finds overdue orders in the database itself.
 */
@Injectable()
export class ExpirySweep extends PollingHost {
  /**
   * Overdue pending orders, longest overdue first. "Overdue" is judged on the
   * database clock. Safe on several workers and next to the delayed jobs:
   * selecting an order claims nothing, `expireOrder` decides, and it lets one
   * caller win.
   */
  private readonly orders: OldestFirstSweep = {
    select: (batchSize, skipped) =>
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Order"
        WHERE "paymentStatus" = 'pending' AND "expiresAt" <= now()
          AND "id" <> ALL(${skipped}::text[])
        ORDER BY "expiresAt"
        LIMIT ${batchSize}`.then((rows) => rows.map(({ id }) => id)),
    handle: async (id) => (await this.expiry.expireOrder(id)).outcome === 'expired',
    onError: (id, error) => this.logger.error(`Order ${id} could not be expired`, asStack(error)),
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly expiry: ExpiryService,
    @Inject(ENV) env: Env,
  ) {
    super(ExpirySweep.name, env.EXPIRY_SWEEP_SECONDS * 1_000, 'Expiry sweep failed');
  }

  /**
   * Expires one batch and reports how many orders it found and how many of
   * those it expired itself. `skipped`: orders that failed earlier in the
   * same poll (see drainOldestFirst); this batch adds its own failures.
   */
  async sweep(batchSize = BATCH_SIZE, skipped: string[] = []) {
    const { selected, handled } = await sweepBatch(this.orders, batchSize, skipped);
    return { selected, expired: handled };
  }

  /** One poll: batch after batch until the backlog is gone (see drainOldestFirst). */
  async drain(batchSize = BATCH_SIZE): Promise<void> {
    await drainOldestFirst(this.orders, batchSize, () => this.stopping);
  }
}
