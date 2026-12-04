import { setTimeout as sleep } from 'node:timers/promises';
import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { ENV, type Env } from '../config/config.module';
import { DrainingWorkerHost } from '../queues/draining-worker-host';
import { QUEUE } from '../queues/queue-names';
import { type RefundOutcome, RefundProcessingService } from './refund-processing.service';

/** Refunds processed at the same time by one worker process. */
const CONCURRENCY = 5;

/** Runs the job that the relay adds for every requested refund. */
@Processor(QUEUE.refund, { concurrency: CONCURRENCY })
export class RefundProcessor extends DrainingWorkerHost {
  private readonly logger = new Logger(RefundProcessor.name);

  constructor(
    private readonly refunds: RefundProcessingService,
    @Inject(ENV) private readonly env: Env,
  ) {
    super();
  }

  /**
   * The wait stands in for the call to a payment provider. It happens before
   * the transaction, never inside it: a transaction that waits on something
   * outside the database holds its connection and its row locks for as long.
   * A real provider call would sit in the same place, with the refund id as
   * its idempotency key, because a job that is retried makes the call again.
   */
  async process(job: Job<{ orderId: string }>): Promise<RefundOutcome> {
    await sleep(this.env.REFUND_SIMULATED_DELAY_MS);
    return this.refunds.complete(job.data.orderId);
  }

  /**
   * A failed attempt is otherwise silent. After the last one the job stays in
   * the failed list and the sweep completes the refund instead.
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job<{ orderId: string }> | undefined, error: Error): void {
    const attempt = job ? `attempt ${job.attemptsMade} of ${job.opts.attempts ?? 1}` : 'job lost';
    this.logger.error(`Refund job ${job?.id ?? 'unknown'} failed (${attempt}): ${error.message}`);
  }
}
