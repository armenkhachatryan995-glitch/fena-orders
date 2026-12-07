import { MAX_FAILED_PAYMENT_ATTEMPTS } from '@fena/shared';
import { HttpStatus, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DomainError } from '../common/domain-error';
import { replayOrRethrow } from '../common/idempotency';
import { ORDER_CONFIRMATION_EMAIL } from '../notifications/email-types';
import type { PaymentAttemptDto } from '../orders/dto/order-response';
import { PAYMENT_ATTEMPT_SELECT } from '../orders/order-detail-select';
import { OrderQueryService } from '../orders/order-query.service';
import { type PaymentState, lockPaymentState, markPaidIfPayable } from '../orders/payment-deadline';
import { OutboxService } from '../outbox/outbox.service';
import type { DbClient } from '../prisma/db-client';
import { PrismaService } from '../prisma/prisma.service';
import { WRITE_TRANSACTION_OPTIONS } from '../prisma/write-transaction';
import type { PaymentRequestOutcome, PaymentResultDto } from './dto/pay.dto';

const SIMULATED_DECLINE_REASON = 'Simulated decline';

/** The stored outcome each requested outcome leads to. */
const STORED_OUTCOME = { succeed: 'succeeded', fail: 'failed' } as const;

export interface PaymentResult extends PaymentResultDto {
  /** False when the idempotency key was seen before and the stored attempt is returned. */
  created: boolean;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly orders: OrderQueryService,
  ) {}

  /**
   * Records one simulated payment attempt. A success moves the order to paid
   * and writes everything that follows from it (coupon used, customer counter,
   * pending confirmation email, `order.paid` event) in the same transaction.
   * Repeating a request with the same idempotency key returns the attempt
   * recorded the first time, even when the order can no longer be paid.
   */
  async pay(
    orderId: string,
    outcome: PaymentRequestOutcome,
    idempotencyKey: string,
  ): Promise<PaymentResult> {
    if (!isUUID(orderId)) throw orderNotFound();

    const existing = await this.findReplay(idempotencyKey, orderId, outcome);
    if (existing) return this.result(orderId, existing, false);

    let attempt: PaymentAttemptDto;
    try {
      attempt = await this.prisma.$transaction(
        (tx) =>
          outcome === 'succeed'
            ? this.succeed(tx, orderId, idempotencyKey)
            : this.decline(tx, orderId, idempotencyKey),
        WRITE_TRANSACTION_OPTIONS,
      );
    } catch (error) {
      const winner = await replayOrRethrow(error, () =>
        this.findReplay(idempotencyKey, orderId, outcome),
      );
      return this.result(orderId, winner, false);
    }
    return this.result(orderId, attempt, true);
  }

  private async result(
    orderId: string,
    attempt: PaymentAttemptDto,
    created: boolean,
  ): Promise<PaymentResult> {
    return { order: await this.orders.getDetail(orderId), attempt, created };
  }

  /**
   * The attempt already stored under this key, or null when the key is new.
   * 409 IDEMPOTENCY_KEY_REUSED when the key belongs to a different request.
   */
  private async findReplay(
    idempotencyKey: string,
    orderId: string,
    outcome: PaymentRequestOutcome,
  ): Promise<PaymentAttemptDto | null> {
    const existing = await this.prisma.paymentAttempt.findUnique({
      where: { idempotencyKey },
      select: { ...PAYMENT_ATTEMPT_SELECT, orderId: true },
    });
    if (!existing) return null;

    const { orderId: paidOrderId, ...attempt } = existing;
    if (paidOrderId !== orderId || attempt.outcome !== STORED_OUTCOME[outcome]) {
      throw new DomainError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request',
        HttpStatus.CONFLICT,
      );
    }
    return attempt;
  }

  private async succeed(
    tx: DbClient,
    orderId: string,
    idempotencyKey: string,
  ): Promise<PaymentAttemptDto> {
    // The conditional UPDATE is the guard: of any number of simultaneous
    // payments, and of a payment racing the expiry, only one can match.
    const paid = await markPaidIfPayable(tx, orderId);
    if (!paid) throw notPayable(await lockPaymentState(tx, orderId));
    // Counted under the row lock the UPDATE took; throwing rolls it back.
    await refuseAfterAttemptLimit(tx, orderId);

    const attempt = await tx.paymentAttempt.create({
      data: { orderId, outcome: 'succeeded', idempotencyKey },
      select: PAYMENT_ATTEMPT_SELECT,
    });
    // The coupon stays tied to the order; `usedAt` makes the hold permanent.
    await tx.discountCoupon.updateMany({
      where: { reservedByOrderId: orderId },
      data: { usedAt: paid.paidAt },
    });
    await tx.customer.update({
      where: { id: paid.customerId },
      data: { completedOrdersCount: { increment: 1 } },
      select: { id: true },
    });
    // Only rows are written here. The worker sends the email after the relay
    // has delivered the event, so a mail outage cannot fail a payment.
    // Dated by the database default: the `now()` of this transaction, `paidAt`.
    await tx.emailNotification.create({
      data: { orderId, type: ORDER_CONFIRMATION_EMAIL },
      select: { id: true },
    });
    await this.outbox.add(tx, 'order.paid', { orderId });
    return attempt;
  }

  private async decline(
    tx: DbClient,
    orderId: string,
    idempotencyKey: string,
  ): Promise<PaymentAttemptDto> {
    // The row lock keeps the order payable until the attempt is stored: a
    // decline is never recorded on an order that was paid or expired meanwhile.
    const state = await lockPaymentState(tx, orderId);
    if (!isPayableState(state)) throw notPayable(state);
    // Counted under the row lock: two declines at once cannot both be the tenth.
    await refuseAfterAttemptLimit(tx, orderId);

    return tx.paymentAttempt.create({
      data: {
        orderId,
        outcome: 'failed',
        failureReason: SIMULATED_DECLINE_REASON,
        idempotencyKey,
      },
      select: PAYMENT_ATTEMPT_SELECT,
    });
  }
}

/**
 * 409 TOO_MANY_PAYMENT_ATTEMPTS once the order has used up its failed
 * attempts. Without a limit every attempt with a fresh key is stored: an
 * unbounded number of rows per order. After the limit nothing is accepted,
 * not even a success: with a real provider the outcome is only known after
 * the attempt, and a card attempt limit is what providers do too. The order
 * then expires as usual and frees its stock and coupon.
 */
async function refuseAfterAttemptLimit(tx: DbClient, orderId: string): Promise<void> {
  const failed = await tx.paymentAttempt.count({ where: { orderId, outcome: 'failed' } });
  if (failed >= MAX_FAILED_PAYMENT_ATTEMPTS) {
    throw new DomainError(
      'TOO_MANY_PAYMENT_ATTEMPTS',
      `This order had ${MAX_FAILED_PAYMENT_ATTEMPTS} failed payment attempts and cannot be paid any more`,
      HttpStatus.CONFLICT,
      { maxFailedAttempts: MAX_FAILED_PAYMENT_ATTEMPTS },
    );
  }
}

function isPayableState(state: PaymentState | null): state is PaymentState {
  return state !== null && state.paymentStatus === 'pending' && !state.deadlinePassed;
}

function orderNotFound(): DomainError {
  return new DomainError('ORDER_NOT_FOUND', 'Order not found', HttpStatus.NOT_FOUND);
}

/** Why the order in this state cannot be paid. */
function notPayable(state: PaymentState | null): DomainError {
  if (!state) return orderNotFound();
  // `expiresAt` is the source of truth: a pending order past it has expired
  // even if the expiry job has not recorded that yet.
  if (
    state.paymentStatus === 'expired' ||
    (state.paymentStatus === 'pending' && state.deadlinePassed)
  ) {
    return new DomainError(
      'ORDER_EXPIRED',
      'The payment window of this order has ended',
      HttpStatus.CONFLICT,
    );
  }
  return new DomainError(
    'ORDER_NOT_PAYABLE',
    `An order with payment status "${state.paymentStatus}" cannot be paid`,
    HttpStatus.CONFLICT,
    { paymentStatus: state.paymentStatus },
  );
}
