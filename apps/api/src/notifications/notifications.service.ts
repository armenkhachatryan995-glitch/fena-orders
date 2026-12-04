import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ORDER_CONFIRMATION_EMAIL } from './email-types';
import { MAILER, type Mailer } from './mailer';
import { renderOrderConfirmation } from './order-confirmation.template';

/** `SystemSetting` key of the demo switch that makes every send fail. */
export const EMAIL_FAILURE_MODE_SETTING = 'email_failure_mode';

/**
 * How long one send may own its notification. Must be longer than the longest
 * a send can take (the SMTP timeouts in mailer.ts add up to well under half of
 * it), so that a claim never runs out under a worker that is still sending.
 */
export const SEND_LEASE_MS = 60_000;

/** Longest `lastError` kept on a notification; the full error is in the log. */
const LAST_ERROR_MAX_LENGTH = 500;

/**
 * - `sent`: this call sent the email.
 * - `already_sent`: it went out earlier. Nothing to do, ever.
 * - `busy`: another worker is sending it right now. Look again in `retryInMs`
 *   (a duration measured on the database clock): by then that worker has
 *   either marked it sent or lost its claim.
 * - `not_found`: the order has no such notification.
 */
export type SendResult =
  { outcome: 'sent' | 'already_sent' | 'not_found' } | { outcome: 'busy'; retryInMs: number };
export type SendOutcome = SendResult['outcome'];

@Injectable()
export class NotificationsService {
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
   * What remains is at-least-once. If the mail server accepted the message
   * and the worker dies (or loses the database) before step 3, the email is
   * sent again after the lease: one duplicate, never a lost email. SMTP has no
   * way to close that window. A real provider would get the notification id
   * as idempotency key (`MailMessage.idempotencyKey`) and drop the repeat.
   */
  async sendOrderConfirmation(
    orderId: string,
    { lastAttempt = false }: { lastAttempt?: boolean } = {},
  ): Promise<SendResult> {
    const notificationId = await this.claim(orderId);
    if (!notificationId) return this.whyNotClaimed(orderId);

    try {
      if (await this.failureModeOn()) throw new Error('Simulated email outage');
      await this.mailer.send(await this.confirmationFor(orderId, notificationId));
    } catch (error) {
      // `lastAttempt` comes from the job: after its final attempt nothing
      // will try again by itself, and the notification says so (`failed`).
      // Written here, in the job, and not in a worker event handler: this
      // statement has finished before the job is reported as failed, so the
      // two cannot be separated by a shutdown.
      const message = (error instanceof Error ? error.message : String(error)).slice(
        0,
        LAST_ERROR_MAX_LENGTH,
      );
      await this.prisma.$executeRaw`
        UPDATE "EmailNotification"
        SET "lastError" = ${message},
            "claimedUntil" = NULL,
            "status" = CASE WHEN ${lastAttempt} THEN 'failed'::"EmailStatus" ELSE "status" END
        WHERE "id" = ${notificationId}`;
      throw error;
    }

    // Not inside the try: if this statement fails, the email did go out, and
    // recording a "send error" would be wrong. The claim then stays until the
    // lease ends and the retry sends once more (the at-least-once window).
    await this.prisma.$executeRaw`
      UPDATE "EmailNotification"
      SET "status" = 'sent', "sentAt" = now(), "lastError" = NULL, "claimedUntil" = NULL
      WHERE "id" = ${notificationId}`;
    return { outcome: 'sent' };
  }

  /**
   * Takes the notification for one send attempt; null when it cannot be taken.
   * `<> 'sent'` rather than `= 'pending'`: a `failed` notification may be sent
   * too, which is what a manual retry does. Time is the database's (ONE CLOCK,
   * see orders/payment-deadline.ts), so workers with different clocks agree
   * on when a claim ends.
   */
  private async claim(orderId: string): Promise<string | null> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "EmailNotification"
      SET "attempts" = "attempts" + 1,
          "claimedUntil" = now() + ${SEND_LEASE_MS}::int * interval '1 millisecond'
      WHERE "orderId" = ${orderId} AND "type" = ${ORDER_CONFIRMATION_EMAIL}
        AND "status" <> 'sent'
        AND ("claimedUntil" IS NULL OR "claimedUntil" <= now())
      RETURNING "id"`;
    return rows[0]?.id ?? null;
  }

  private async whyNotClaimed(orderId: string): Promise<SendResult> {
    const rows = await this.prisma.$queryRaw<{ status: string; claimedForMs: number | null }[]>`
      SELECT "status"::text AS "status",
             ceil(extract(epoch FROM "claimedUntil" - now()) * 1000)::float8 AS "claimedForMs"
      FROM "EmailNotification"
      WHERE "orderId" = ${orderId} AND "type" = ${ORDER_CONFIRMATION_EMAIL}`;
    const row = rows[0];
    if (!row) return { outcome: 'not_found' };
    if (row.status === 'sent') return { outcome: 'already_sent' };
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
