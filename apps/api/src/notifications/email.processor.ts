import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import { DrainingWorkerHost } from '../queues/draining-worker-host';
import { QUEUE } from '../queues/queue-names';
import { NotificationsService, type SendOutcome } from './notifications.service';

/** Emails sent at the same time by one worker process. */
const CONCURRENCY = 5;
/** Added to the wait for another worker's claim, so the job does not wake a moment early. */
const WAKE_MARGIN_MS = 100;

/** Runs the job that the relay adds for every paid order. */
@Processor(QUEUE.email, { concurrency: CONCURRENCY })
export class EmailProcessor extends DrainingWorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(private readonly notifications: NotificationsService) {
    super();
  }

  /**
   * A failed send is thrown, and BullMQ retries the job with exponential
   * backoff up to `EMAIL_MAX_ATTEMPTS` (set on the job by the outbox route).
   * After the last attempt the job stays in the failed list and the
   * notification is `failed`, until someone retries it by hand.
   *
   * `busy` (another worker is sending this very email) is neither success nor
   * failure: the job goes back to the delayed set until that worker's claim
   * has ended, without using one of its attempts, and then looks again. Same
   * mechanism as the early expiry job, see ExpiryProcessor.
   */
  async process(job: Job<{ orderId: string }>, token?: string): Promise<SendOutcome> {
    // `attemptsMade` counts the attempts that have finished, so during the
    // last one it is `attempts - 1`.
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const result = await this.notifications.sendOrderConfirmation(job.data.orderId, {
      lastAttempt,
    });
    if (result.outcome === 'busy') {
      await job.moveToDelayed(Date.now() + result.retryInMs + WAKE_MARGIN_MS, token);
      throw new DelayedError();
    }
    return result.outcome;
  }

  /** A failed attempt is otherwise silent. The state itself is kept by the service. */
  @OnWorkerEvent('failed')
  onFailed(job: Job<{ orderId: string }> | undefined, error: Error): void {
    const attempt = job ? `attempt ${job.attemptsMade} of ${job.opts.attempts ?? 1}` : 'job lost';
    this.logger.error(`Email job ${job?.id ?? 'unknown'} failed (${attempt}): ${error.message}`);
  }
}
