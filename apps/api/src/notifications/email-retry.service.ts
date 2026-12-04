import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { withTimeout } from '../common/with-timeout';
import { ENV, type Env } from '../config/config.module';
import { routeOutboxEvent } from '../outbox/outbox-routes';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUE } from '../queues/queue-names';
import { ORDER_CONFIRMATION_EMAIL } from './email-types';

/** Longest the retry waits for Redis before it gives up; see `withTimeout`. */
const REDIS_TIMEOUT_MS = 3_000;

/**
 * Manual retry of a confirmation email that used up its attempts. Lives in
 * its own module, without the processor, because it is called from the API's
 * system tools: the one place where the API process talks to Redis.
 */
@Injectable()
export class EmailRetryService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    @InjectQueue(QUEUE.email) private readonly emailQueue: Queue,
  ) {}

  /**
   * Puts the failed confirmation email of the order back in the queue. False
   * when the order has no failed one. Throws `TimeoutError` when Redis does
   * not answer; nothing has changed then.
   *
   * Why Redis directly and not a new outbox row: every email job of an order
   * has the same job id (`email-<orderId>`, that is what makes a duplicate
   * publish a no-op), and the failed job still holds that id. A republished
   * event would be dropped as a duplicate of it. So the failed job itself is
   * retried; when it is gone (Redis was wiped, someone removed it) a new one
   * is added, built by the same route the relay uses.
   *
   * Redis first, the database second. The job does not need the status to be
   * `pending` (it sends anything that is not `sent`), so the status change is
   * only what people see, and if it were done first and Redis then failed,
   * the email would show "pending" with no job behind it.
   */
  async retryFailed(orderId: string): Promise<boolean> {
    const where = { orderId, type: ORDER_CONFIRMATION_EMAIL, status: 'failed' } as const;
    if ((await this.prisma.emailNotification.count({ where })) === 0) return false;

    await withTimeout(this.requeue(orderId), REDIS_TIMEOUT_MS);

    // Conditional: when the job was quick and the email is `sent` by now, it stays `sent`.
    await this.prisma.emailNotification.updateMany({ where, data: { status: 'pending' } });
    return true;
  }

  private async requeue(orderId: string): Promise<void> {
    const route = routeOutboxEvent(
      { type: 'order.paid', payload: { orderId } },
      { emailMaxAttempts: this.env.EMAIL_MAX_ATTEMPTS, emailBackoffMs: this.env.EMAIL_BACKOFF_MS },
      new Date(), // only used for delays; the email route has none
    );
    if (!route) throw new Error('order.paid has no route');

    const job = await this.emailQueue.getJob(route.options.jobId);
    const state = job ? await job.getState() : 'missing';
    if (job && state === 'failed') {
      // Back to waiting with a full set of attempts and their backoff.
      await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
    } else if (state === 'missing' || state === 'completed') {
      // A completed job still holds the id; it has to go before a new add counts.
      await job?.remove();
      await this.emailQueue.add(route.name, route.data, route.options);
    }
    // Otherwise the job is waiting, delayed or active: it is on its way already.
  }
}
