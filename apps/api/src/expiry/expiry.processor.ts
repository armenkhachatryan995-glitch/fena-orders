import { Processor } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { DrainingWorkerHost } from '../queues/draining-worker-host';
import { QUEUE } from '../queues/queue-names';
import { type ExpiryOutcome, ExpiryService } from './expiry.service';

/** Orders expired at the same time by one worker process. */
const CONCURRENCY = 5;

/** Runs the delayed job that the relay adds for every created order. */
@Processor(QUEUE.orderExpiry, { concurrency: CONCURRENCY })
export class ExpiryProcessor extends DrainingWorkerHost {
  constructor(private readonly expiry: ExpiryService) {
    super();
  }

  /**
   * The job's delay was computed on a process clock, the deadline lives on
   * the database clock. When the job wakes before the database agrees that
   * the order is due, it fails on purpose: BullMQ retries it with backoff.
   * Every other outcome is final and completes the job.
   */
  async process(job: Job<{ orderId: string }>): Promise<ExpiryOutcome> {
    const outcome = await this.expiry.expireOrder(job.data.orderId);
    if (outcome === 'not_due') {
      throw new Error(`Order ${job.data.orderId} is not due yet on the database clock; retrying`);
    }
    return outcome;
  }
}
