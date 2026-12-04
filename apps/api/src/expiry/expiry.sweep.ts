import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { PollingLoop } from '../common/polling-loop';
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
   * returns how many this call expired. "Overdue" is judged on the database
   * clock. Safe on several workers and next to the delayed jobs: selecting an
   * order claims nothing, `expireOrder` decides, and it lets one caller win.
   */
  async sweep(batchSize = BATCH_SIZE): Promise<number> {
    const overdue = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Order"
      WHERE "paymentStatus" = 'pending' AND "expiresAt" <= now()
      ORDER BY "expiresAt"
      LIMIT ${batchSize}`;

    let expired = 0;
    for (const { id } of overdue) {
      try {
        if ((await this.expiry.expireOrder(id)).outcome === 'expired') expired++;
      } catch (error) {
        // One bad order must not keep the others pending; the next sweep retries it.
        this.logger.error(`Order ${id} could not be expired`, asStack(error));
      }
    }
    return expired;
  }

  /** One poll: sweeps until a batch is not fully expired, so a backlog drains at once. */
  private async drain(): Promise<void> {
    while ((await this.sweep()) === BATCH_SIZE);
  }
}

function asStack(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}
