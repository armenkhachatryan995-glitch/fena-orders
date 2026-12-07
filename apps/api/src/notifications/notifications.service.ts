import { Inject, Injectable, Logger } from '@nestjs/common';
import { TimeoutError, withTimeout } from '../common/with-timeout';
import { PrismaService } from '../prisma/prisma.service';
import { EMAIL_FAILURE_MODE_SETTING, ORDER_CONFIRMATION_EMAIL } from './email-types';
import { MAILER, type Mailer } from './mailer';
import { renderOrderConfirmation } from './order-confirmation.template';

/**
 * How long one send may own its notification. When it is over, another worker
 * may claim the notification and send, so it must outlast every send that is
 * still going: see `SEND_TIMEOUT_MS`.
 */
export const SEND_LEASE_MS = 60_000;

/**
 * Longest one send may take, from the claim to the mail server's answer. The
 * attempt is cut off here and counts as failed.
 *
 * The SMTP timeouts in mailer.ts cannot give this guarantee. Each of them
 * bounds one step (connect, greeting, a silence on the socket), an SMTP
 * conversation has several steps, and the database reads before it have no
 * limit at all, so together they can exceed the lease. This is the one limit
 * on the whole attempt, and it is derived from the lease so that the two
 * cannot drift apart: half of it leaves the other half for recording the
 * result. A slow mail server or database can therefore not outlive a claim;
 * only a stalled process can (see "fencing" below).
 */
export const SEND_TIMEOUT_MS = SEND_LEASE_MS / 2;

/** Longest `lastError` kept on a notification; the full error is in the log. */
const LAST_ERROR_MAX_LENGTH = 500;

/**
 * - `sent`: this call sent the email.
 * - `already_sent`: it went out earlier. Nothing to do, ever.
 * - `busy`: another worker is sending it right now. Look again in `retryInMs`
 *   (a duration measured on the database clock): by then that worker has
 *   either marked it sent or lost its claim.
 * - `not_found`: the order has no such notification.
 * - `order_refunded`: the order is no longer `paid` (a refund was requested
 *   before the email went out). A confirmation would be false; never sent.
 */
export type SendResult =
  | { outcome: 'sent' | 'already_sent' | 'not_found' | 'order_refunded' }
  | { outcome: 'busy'; retryInMs: number };
export type SendOutcome = SendResult['outcome'];

/** One claimed send attempt. */
interface Claim {
  notificationId: string;
  /**
   * The value of `attempts` this claim set: its fencing token. Every claim
   * increases the counter, so a later claim has a different number, and a
   * worker can tell from it whether the notification is still its own.
   */
  attempt: number;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Sends the confirmation email of a paid order, unless it was sent already
   * or is being sent right now. Throws when the send fails, so that the email
   * job retries with backoff.
   *
   * The database decides whether to send, not the BullMQ job id: a finished
   * job is trimmed from Redis after a while, and the same event published
   * again would then run as a new job. Three steps, each a single statement:
   *
   * 1. Claim. One conditional UPDATE lets a worker through only if the
   *    notification is not sent and no other worker holds it. The same
   *    statement counts the attempt, so `attempts` is exactly the number of
   *    sends that were started, whatever job or retry started them.
   * 2. Send. Outside any transaction: an SMTP conversation can take seconds,
   *    and a transaction held open that long would pin a database connection
   *    per email in flight.
   * 3. Record the result and give the claim back.
   *
   * The claim is a lease (`claimedUntil`), not a lock: if the worker dies
   * between 1 and 3 nobody has to clean up, the claim runs out and the retry
   * of the job sends.
   *
   * Fencing. A lease can be outlived: a process that stalls (a long pause, a
   * frozen container) wakes up after its claim has run out and another worker
   * has taken the notification. What it then reports is treated by kind:
   * - A failure is stale news. It is written only while the notification
   *   still carries this claim's attempt number and is not sent; otherwise it
   *   would turn the other worker's `sent` into `failed` (and a manual retry
   *   would send again), or hand out the claim the other worker is holding.
   * - A success is a fact, the mail server took the message, so it is
   *   recorded whoever holds the claim now. Only an existing `sent` is kept.
   *
   * What remains is at-least-once. If the mail server accepted the message
   * and the worker dies (or loses the database) before step 3, or a stalled
   * worker and the one that took over both send, the customer gets the email
   * twice: a duplicate, never a lost email. SMTP has no way to close that
   * window. A real provider would get the notification id as idempotency key
   * (`MailMessage.idempotencyKey`) and drop the repeat.
   */
  async sendOrderConfirmation(
    orderId: string,
    {
      lastAttempt = false,
      timeoutMs = SEND_TIMEOUT_MS,
    }: { lastAttempt?: boolean; /** Tests shorten it. */ timeoutMs?: number } = {},
  ): Promise<SendResult> {
    const claim = await this.claim(orderId);
    if (!claim) return this.whyNotClaimed(orderId);

    try {
      await withTimeout(this.send(orderId, claim.notificationId), timeoutMs);
    } catch (error) {
      // A send cut off by the timeout is not cancelled: the mail server may
      // still take the message. So the claim is kept, and the rest of the
      // lease (the other half, see SEND_TIMEOUT_MS) covers the abandoned send;
      // a retry that came at once would send a second copy next to it. A send
      // that failed outright is over, and gives the claim back at once.
      const releaseClaim = !(error instanceof TimeoutError);
      if (await this.recordFailure(claim, error, lastAttempt, releaseClaim)) throw error;

      // The claim was lost while this worker was sending.
      const sent = await this.isSent(claim.notificationId);
      this.logger.warn(
        `Email attempt ${claim.attempt} of notification ${claim.notificationId} failed after ` +
          `its claim was taken over; ${sent ? 'the email was sent by another worker' : 'not recorded'}`,
      );
      // Sent in the meantime: nothing is left to do, and failing the job with
      // this error would send someone looking for a problem that is not there.
      if (sent) return { outcome: 'already_sent' };
      // Not sent yet: fail as usual, so that the job's retry looks again.
      throw error;
    }

    // Not inside the try: if this statement fails, the email did go out, and
    // recording a "send error" would be wrong. The claim then stays until the
    // lease ends and the retry sends once more (the at-least-once window).
    const recorded = await this.prisma.$executeRaw`
      UPDATE "EmailNotification"
      SET "status" = 'sent', "sentAt" = now(), "lastError" = NULL, "claimedUntil" = NULL
      WHERE "id" = ${claim.notificationId} AND "status" <> 'sent'`;
    if (recorded === 0) {
      this.logger.warn(
        `Notification ${claim.notificationId} was sent twice: attempt ${claim.attempt} outlived its claim`,
      );
    }
    return { outcome: 'sent' };
  }

  /** Step 2. Everything in here is under the send timeout. */
  private async send(orderId: string, notificationId: string): Promise<void> {
    if (await this.failureModeOn()) throw new Error('Simulated email outage');
    await this.mailer.send(await this.confirmationFor(orderId, notificationId));
  }

  /**
   * Records a failed attempt and, if `releaseClaim`, gives the claim back;
   * false when the claim is no longer this worker's (see "fencing" above) and
   * nothing was written.
   *
   * `lastAttempt` comes from the job: after its final attempt nothing will
   * try again by itself, and the notification says so (`failed`). Written
   * here, in the job, and not in a worker event handler: this statement has
   * finished before the job is reported as failed, so the two cannot be
   * separated by a shutdown.
   */
  private async recordFailure(
    claim: Claim,
    error: unknown,
    lastAttempt: boolean,
    releaseClaim: boolean,
  ): Promise<boolean> {
    const message = (error instanceof Error ? error.message : String(error)).slice(
      0,
      LAST_ERROR_MAX_LENGTH,
    );
    const recorded = await this.prisma.$executeRaw`
      UPDATE "EmailNotification"
      SET "lastError" = ${message},
          "claimedUntil" = CASE WHEN ${releaseClaim} THEN NULL ELSE "claimedUntil" END,
          "status" = CASE WHEN ${lastAttempt} THEN 'failed'::"EmailStatus" ELSE "status" END
      WHERE "id" = ${claim.notificationId}
        AND "attempts" = ${claim.attempt}
        AND "status" <> 'sent'`;
    return recorded === 1;
  }

  private async isSent(notificationId: string): Promise<boolean> {
    const sent = await this.prisma.emailNotification.count({
      where: { id: notificationId, status: 'sent' },
    });
    return sent === 1;
  }

  /**
   * For a job that ended for good without `sendOrderConfirmation` having
   * recorded it (see EmailProcessor.onFailed): shows the email as `failed`
   * with the reason. True when it changed something.
   *
   * Conditional on `pending`, so it can never undo a `sent`, and when the
   * last attempt did record its failure it matches nothing. A claim is left
   * alone: if a worker is in fact still sending, its result is written as
   * usual, and a success still wins. The same goes for a manual retry that
   * slips in just before this write: its job overwrites the status again.
   */
  async markFailedIfPending(orderId: string, reason: string): Promise<boolean> {
    const updated = await this.prisma.$executeRaw`
      UPDATE "EmailNotification"
      SET "status" = 'failed', "lastError" = ${reason.slice(0, LAST_ERROR_MAX_LENGTH)}
      WHERE "orderId" = ${orderId} AND "type" = ${ORDER_CONFIRMATION_EMAIL}
        AND "status" = 'pending'`;
    return updated === 1;
  }

  /**
   * Takes the notification for one send attempt; null when it cannot be taken.
   * Returns the attempt number it set, which fences the result (see above).
   * `<> 'sent'` rather than `= 'pending'`: a `failed` notification may be sent
   * too, which is what a retry does. Time is the database's (ONE CLOCK, see
   * orders/payment-deadline.ts), so workers with different clocks agree on
   * when a claim ends. `lastActivityAt` tells the email sweep that this email
   * is being worked on: it only takes emails nobody has touched for a while.
   * Only while the order is `paid`: once a refund was requested, "your order
   * is confirmed" would be false (RefundsService marks the email as not sent).
   */
  private async claim(orderId: string): Promise<Claim | null> {
    const rows = await this.prisma.$queryRaw<Claim[]>`
      UPDATE "EmailNotification"
      SET "attempts" = "attempts" + 1,
          "lastActivityAt" = now(),
          "claimedUntil" = now() + ${SEND_LEASE_MS}::int * interval '1 millisecond'
      WHERE "orderId" = ${orderId} AND "type" = ${ORDER_CONFIRMATION_EMAIL}
        AND "status" <> 'sent'
        AND ("claimedUntil" IS NULL OR "claimedUntil" <= now())
        AND EXISTS (SELECT 1 FROM "Order" o
                    WHERE o."id" = "EmailNotification"."orderId" AND o."paymentStatus" = 'paid')
      RETURNING "id" AS "notificationId", "attempts" AS "attempt"`;
    return rows[0] ?? null;
  }

  private async whyNotClaimed(orderId: string): Promise<SendResult> {
    const rows = await this.prisma.$queryRaw<
      { status: string; orderPaid: boolean; claimedForMs: number | null }[]
    >`
      SELECT n."status"::text AS "status",
             o."paymentStatus" = 'paid' AS "orderPaid",
             ceil(extract(epoch FROM n."claimedUntil" - now()) * 1000)::float8 AS "claimedForMs"
      FROM "EmailNotification" n JOIN "Order" o ON o."id" = n."orderId"
      WHERE n."orderId" = ${orderId} AND n."type" = ${ORDER_CONFIRMATION_EMAIL}`;
    const row = rows[0];
    if (!row) return { outcome: 'not_found' };
    if (row.status === 'sent') return { outcome: 'already_sent' };
    if (!row.orderPaid) return { outcome: 'order_refunded' };
    // The claim may have ended between the two statements: then look again at once.
    return { outcome: 'busy', retryInMs: Math.max(0, row.claimedForMs ?? 0) };
  }

  private async failureModeOn(): Promise<boolean> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: EMAIL_FAILURE_MODE_SETTING },
    });
    return setting?.value === 'on';
  }

  /** Reads the order as it is now and renders the email. Nothing is cached between attempts. */
  private async confirmationFor(orderId: string, notificationId: string) {
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        id: true,
        currency: true,
        vatRateBps: true,
        couponCode: true,
        subtotalMinor: true,
        discountMinor: true,
        vatMinor: true,
        totalMinor: true,
        customer: { select: { name: true, email: true } },
        lines: {
          orderBy: { position: 'asc' },
          select: { productName: true, quantity: true, totalMinor: true },
        },
      },
    });
    const { customer, ...rest } = order;
    return {
      to: customer.email,
      idempotencyKey: notificationId,
      ...renderOrderConfirmation({ ...rest, customerName: customer.name }),
    };
  }
}
