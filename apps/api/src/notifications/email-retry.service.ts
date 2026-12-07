import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import { withTimeout } from '../common/with-timeout';
import { ENV, type Env } from '../config/config.module';
import { routeOutboxEvent } from '../outbox/outbox-routes';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUE } from '../queues/queue-names';
import { ORDER_CONFIRMATION_EMAIL } from './email-types';

/** Longest the retry waits for Redis before it gives up; see `withTimeout`. */
const REDIS_TIMEOUT_MS = 3_000;

/**
 * - `queued`: a job for the email is in the queue again.
 * - `already_queued`: nothing was done, because a job for it is waiting or
 *   running right now.
 * - `not_found`: the order has no confirmation email that is still to be sent.
 * - `order_refunded`: the email was not sent and never will be, because the
 *   order was refunded first (see NotificationsService.claim).
 */
export type EmailRetryOutcome = 'queued' | 'already_queued' | 'not_found' | 'order_refunded';

/**
 * Puts a confirmation email whose job has given up or is lost back in the
 * queue. Two callers: the email sweep of the worker, which does it by itself
 * for emails that have been idle for a while, and the manual Retry of the
 * API's system tools, for someone who does not want to wait or for an email
 * the sweep has given up on. Lives in its own module, without the processor,
 * because of that second caller: the one place where the API process talks
 * to Redis.
 */
@Injectable()
export class EmailRetryService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    @InjectQueue(QUEUE.email) private readonly emailQueue: Queue,
  ) {}

  /**
   * Puts the confirmation email of the order back in the queue. Throws
   * `TimeoutError` when Redis does not answer in time. The status is then
   * unchanged, but the abandoned call is not cancelled (see `withTimeout`):
   * the job may still be queued once Redis is back. That is safe, a job
   * sends whatever is not `sent`, and so is asking again.
   *
   * Which emails: every one that is not `sent` and has no live job. Not only
   * the `failed` ones, because a notification can be left `pending` with a
   * dead job: when the last attempt could not record its failure (the
   * database was away), or when the job is gone from Redis. Asking for
   * `failed` would lock those out of the retry that can recover them.
   * So the notification says whether there is anything to send, and the job
   * in Redis says whether someone is on it already.
   *
   * Why Redis directly and not a new outbox row: every email job of an order
   * has the same job id (`email-<orderId>`, that is what makes a duplicate
   * publish a no-op), and the failed job still holds that id. A republished
   * event would be dropped as a duplicate of it. So the failed job itself is
   * retried; when it is gone (Redis was wiped, someone removed it) a new one
   * is added, built by the same route the relay uses.
   *
   * Redis first, the database second, and the database only if a job really
   * was queued. The job does not need the status to be `pending` (it sends
   * anything that is not `sent`), so the status change is only what people
   * see: "pending" must mean that a job is behind it.
   */
  async retryFailed(orderId: string): Promise<EmailRetryOutcome> {
    // Every order id is a UUID. Checked before the database sees it: a NUL
    // byte (`%00` in the URL) would make Postgres fail the query with a 500.
    if (!isUUID(orderId)) return 'not_found';
    const unsent = { orderId, type: ORDER_CONFIRMATION_EMAIL, status: { not: 'sent' } } as const;
    if ((await this.prisma.emailNotification.count({ where: unsent })) === 0) return 'not_found';
    const paid = await this.prisma.order.count({ where: { id: orderId, paymentStatus: 'paid' } });
    if (paid === 0) return 'order_refunded';

    if (!(await withTimeout(this.requeue(orderId), REDIS_TIMEOUT_MS))) return 'already_queued';

    // Conditional: when the job was quick and the email is `sent` by now, it stays `sent`.
    await this.prisma.emailNotification.updateMany({
      where: { ...unsent, status: 'failed' },
      data: { status: 'pending' },
    });
    return 'queued';
  }

  /** True when this call put a job in the queue; false when one was there already. */
  private async requeue(orderId: string): Promise<boolean> {
    const route = routeOutboxEvent(
      { type: 'order.paid', payload: { orderId } },
      { emailMaxAttempts: this.env.EMAIL_MAX_ATTEMPTS, emailBackoffMs: this.env.EMAIL_BACKOFF_MS },
      new Date(), // only used for delays; the email route has none
    );
    if (!route) throw new Error('order.paid has no route');

    const job = await this.emailQueue.getJob(route.options.jobId);
    const state = job ? await job.getState() : 'missing';
    if (job && state === 'failed') {
      try {
        // Back to waiting with a full set of attempts and their backoff.
        await job.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
        return true;
      } catch (error) {
        // BullMQ refuses when the job has left the failed list since the
        // line above: a second retry, a moment earlier, has queued it. That
        // is what was asked for, so it is no error. Anything else is one.
        if (await job.isFailed()) throw error;
        return false;
      }
    }
    if (!job || state === 'completed' || state === 'unknown') {
      // A finished job still holds the id; it has to go before a new add counts.
      if (job && !(await this.removeFinished(route.options.jobId, job))) return false;
      await this.emailQueue.add(route.name, route.data, route.options);
      return true;
    }
    // Waiting, delayed or active: a worker has it or will have it. That
    // includes the moment after a last attempt failed, when the notification
    // already says `failed` and BullMQ has not moved the job yet; queueing
    // nothing and still showing "pending" then would strand the email, so
    // the caller is told to try again.
    return false;
  }

  /**
   * Removes a finished job; false when another caller (the sweep, a manual
   * retry) got there first and its new job is already running: BullMQ then
   * refuses to remove the job, which is locked by its worker. That is what
   * was asked for, so no error. Anything else still is one.
   */
  private async removeFinished(jobId: string, job: Job): Promise<boolean> {
    try {
      await job.remove();
      return true;
    } catch (error) {
      const current = await this.emailQueue.getJob(jobId);
      const state = current ? await current.getState() : 'missing';
      if (['completed', 'failed', 'unknown', 'missing'].includes(state)) throw error;
      return false;
    }
  }
}
