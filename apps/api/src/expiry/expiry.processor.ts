import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import { DrainingWorkerHost } from '../queues/draining-worker-host';
import { QUEUE } from '../queues/queue-names';
import { type ExpiryOutcome, ExpiryService } from './expiry.service';

/** Orders expired at the same time by one worker process. */
const CONCURRENCY = 5;
/**
 * Added to the time left when an early job goes back to sleep, so that
 * rounding and timer jitter do not wake it a millisecond early once more.
 */
const WAKE_MARGIN_MS = 100;

/** Runs the delayed job that the relay adds for every created order. */
@Processor(QUEUE.orderExpiry, { concurrency: CONCURRENCY })
export class ExpiryProcessor extends DrainingWorkerHost {
  private readonly logger = new Logger(ExpiryProcessor.name);

  constructor(private readonly expiry: ExpiryService) {
    super();
  }

  /**
   * The job's delay is counted by Redis and worker clocks, the deadline lives
   * on the database clock, so a job can wake before the database agrees that
   * the order is due. That is not an error and must not cost one of the
   * job's attempts: with exponential backoff they would be gone in about
   * 15 seconds and the order would wait for the sweep. Instead the job goes
   * back to the delayed set for the time the database says is left.
   * `moveToDelayed` plus `DelayedError` is BullMQ's way of saying "moved, not
   * finished, not failed" (it passes `skipAttempt`, see bullmq's Job class).
   *
   * Every other outcome is final and completes the job. A real error
   * (database down) is thrown as usual and does use the retries.
   */
  async process(job: Job<{ orderId: string }>, token?: string): Promise<ExpiryOutcome> {
    const result = await this.expiry.expireOrder(job.data.orderId);
    if (result.outcome === 'not_due') {
      // `remainingMs` is a duration from the database; adding it to this
      // process's own "now" gives the right wake-up moment whatever the
      // wall clock of this process says (BullMQ subtracts the same "now").
      await job.moveToDelayed(Date.now() + result.remainingMs + WAKE_MARGIN_MS, token);
      throw new DelayedError();
    }
    return result.outcome;
  }

  /**
   * A failed attempt is otherwise silent. After the last one the job stays in
   * the failed list and the sweep expires the order instead.
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job<{ orderId: string }> | undefined, error: Error): void {
    const attempt = job ? `attempt ${job.attemptsMade} of ${job.opts.attempts ?? 1}` : 'job lost';
    this.logger.error(`Expiry job ${job?.id ?? 'unknown'} failed (${attempt}): ${error.message}`);
  }
}
