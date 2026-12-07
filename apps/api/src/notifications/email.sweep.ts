import { Inject, Injectable } from '@nestjs/common';
import { asStack } from '../common/as-stack';
import { PollingHost } from '../common/polling-host';
import { TimeoutError } from '../common/with-timeout';
import { ENV, type Env } from '../config/config.module';
import { PrismaService } from '../prisma/prisma.service';
import { EmailRetryService } from './email-retry.service';
import { ORDER_CONFIRMATION_EMAIL } from './email-types';

const BATCH_SIZE = 100;
/**
 * How long an unsent email must have been left alone before the sweep queues
 * it again: well above what one email job needs (EMAIL_MAX_ATTEMPTS sends
 * with EMAIL_BACKOFF_MS doubling between them, about 30 s by default), so
 * that the sweep only acts when the job has given up or is lost.
 */
export const EMAIL_SWEEP_AFTER_SECONDS = 300;
/** Age of an unsent email at which the sweep stops retrying it (see below). */
export const EMAIL_GIVE_UP_AFTER_SECONDS = 86_400;

interface EmailSweepResult {
  /** Idle unsent emails this sweep took, at most the batch size. */
  taken: number;
  /** How many of them it put back in the queue. */
  queued: number;
}

/**
 * Safety net for the email job, and the slow second tier of its retries.
 *
 * The job gives up after EMAIL_MAX_ATTEMPTS sends, about 30 seconds with the
 * default backoff: enough for a blip, not for a mail server that is down for
 * ten minutes. And a job that is lost (Redis wiped) never runs at all, while
 * its outbox row is already published. Without this sweep both leave an
 * email unsent until a person presses Retry. The sweep finds such emails in
 * the database and queues them again, so every round of the sweep gives the
 * email a fresh job with a full set of fast attempts.
 *
 * It gives up too, on purpose: an email older than
 * EMAIL_GIVE_UP_AFTER_SECONDS (counted from its creation) is not taken any
 * more. An address that can never be delivered to would otherwise be retried
 * for ever. From then on the email stays as it is, normally `failed`, on the
 * System page, and the manual retry still takes it.
 */
@Injectable()
export class EmailSweep extends PollingHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly retry: EmailRetryService,
    @Inject(ENV) env: Env,
  ) {
    super(EmailSweep.name, env.EMAIL_SWEEP_SECONDS * 1_000, 'Email sweep failed');
  }

  /**
   * Takes one batch of unsent emails that have been idle for longer than
   * `EMAIL_SWEEP_AFTER_SECONDS`, longest idle first, and puts each back in
   * the queue. Idle time and age are judged on the database clock (ONE
   * CLOCK, see orders/payment-deadline.ts).
   *
   * Taking is one statement that selects the emails and sets their
   * `lastActivityAt` to now. That is what makes the sweep safe on several
   * workers: the rows are locked while they are chosen, a second sweep waits,
   * looks again and finds them no longer idle. It also moves the batch out
   * of the way, so the next batch of the same run finds the next emails.
   *
   * Queueing is `EmailRetryService.retryFailed`, the same code as the manual
   * retry: it revives the failed job or adds a new one, and does nothing
   * when a job is still waiting or running. Even if two sweeps did get the
   * same email, the job id is fixed (one job per order), and the send itself
   * is guarded by the claim in NotificationsService: one email.
   *
   * An email that was taken but not queued (its job is still waiting, or
   * Redis was away) is simply looked at again one idle period later.
   */
  async sweep(batchSize = BATCH_SIZE): Promise<EmailSweepResult> {
    const taken = await this.prisma.$queryRaw<{ orderId: string }[]>`
      UPDATE "EmailNotification" SET "lastActivityAt" = now()
      WHERE "id" IN (
        SELECT "id" FROM "EmailNotification"
        WHERE "type" = ${ORDER_CONFIRMATION_EMAIL}
          -- Not <> 'sent': an inequality cannot use the (status, lastActivityAt) index.
          AND "status" IN ('pending', 'failed')
          AND ("claimedUntil" IS NULL OR "claimedUntil" <= now())
          AND "lastActivityAt" <= now() - ${EMAIL_SWEEP_AFTER_SECONDS}::int * interval '1 second'
          AND "createdAt" > now() - ${EMAIL_GIVE_UP_AFTER_SECONDS}::int * interval '1 second'
          -- A refunded order gets no confirmation (see NotificationsService.claim).
          AND EXISTS (SELECT 1 FROM "Order" o
                      WHERE o."id" = "EmailNotification"."orderId" AND o."paymentStatus" = 'paid')
        ORDER BY "lastActivityAt", "id"
        LIMIT ${batchSize}
        FOR UPDATE)
      RETURNING "orderId"`;

    let queued = 0;
    for (const { orderId } of taken) {
      try {
        if ((await this.retry.retryFailed(orderId)) === 'queued') queued++;
      } catch (error) {
        this.logger.error(`Email of order ${orderId} could not be queued again`, asStack(error));
        // Redis does not answer: every other email of the batch would wait
        // for the same timeout, and a shutdown would wait for all of them.
        if (error instanceof TimeoutError) break;
        // Anything else is about this one email; it must not hold up the others.
      }
    }
    return { taken: taken.length, queued };
  }

  /**
   * One poll: sweeps batch after batch so that a backlog (the morning after a
   * long mail outage) is queued at once. It goes on while the batch was full,
   * which means there may be more; every batch moves its emails out of the
   * selection, so this cannot spin. It stops between batches when the worker
   * is shutting down: SIGTERM waits for one batch, not for the backlog.
   */
  async drain(batchSize = BATCH_SIZE): Promise<void> {
    while (!this.stopping) {
      const { taken } = await this.sweep(batchSize);
      if (taken < batchSize) return;
    }
  }
}
