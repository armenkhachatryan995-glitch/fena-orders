import { HttpStatus, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { DomainError } from '../common/domain-error';
import type { OrderDto } from '../orders/dto/order-response';
import { NOT_SENT_ORDER_REFUNDED, ORDER_CONFIRMATION_EMAIL } from '../notifications/email-types';
import { OrderQueryService } from '../orders/order-query.service';
import { lockPaymentState } from '../orders/payment-deadline';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { WRITE_TRANSACTION_OPTIONS } from '../prisma/write-transaction';
import { markRefundPendingIfPaid } from './refund-transitions';

/** The API side of refunds: accepting the request. The worker does the rest. */
@Injectable()
export class RefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly orders: OrderQueryService,
  ) {}

  /**
   * Accepts a full refund of a paid order and returns the order as it is now.
   * One transaction: the order moves to `refund_pending`, the refund is
   * stored for the order's total, and the `refund.requested` event is written
   * for the worker. Either all three exist or none.
   *
   * No idempotency key is needed. The conditional UPDATE lets exactly one
   * request through; a repeat (double click, client retry) finds the order
   * no longer `paid` and gets a clean 409, and the caller can read the state
   * with `GET /orders/:id`. The unique `Refund.orderId` is the database's own
   * guarantee of the same rule: refunds are full, so one per order.
   */
  async request(orderId: string): Promise<OrderDto> {
    if (!isUUID(orderId)) throw orderNotFound();

    await this.prisma.$transaction(async (tx) => {
      const order = await markRefundPendingIfPaid(tx, orderId);
      if (!order) {
        const state = await lockPaymentState(tx, orderId);
        if (!state) throw orderNotFound();
        // A repeat finds the refund already requested: say so, so that a
        // client retrying after a 503 (or a double click) knows it went through.
        const already =
          state.paymentStatus === 'refund_pending' || state.paymentStatus === 'refunded';
        throw new DomainError(
          'ORDER_NOT_REFUNDABLE',
          already
            ? 'A refund was already requested for this order'
            : `An order with payment status "${state.paymentStatus}" cannot be refunded`,
          HttpStatus.CONFLICT,
          { paymentStatus: state.paymentStatus },
        );
      }
      await tx.refund.create({
        data: { orderId, amountMinor: order.totalMinor },
        select: { id: true },
      });
      // A confirmation that has not gone out yet never will: "your order is
      // confirmed" would now be false. The email claim refuses it as well
      // (see NotificationsService.claim); this makes the state say so.
      await tx.emailNotification.updateMany({
        where: { orderId, type: ORDER_CONFIRMATION_EMAIL, status: { not: 'sent' } },
        data: { status: 'failed', lastError: NOT_SENT_ORDER_REFUNDED },
      });
      await this.outbox.add(tx, 'refund.requested', { orderId });
    }, WRITE_TRANSACTION_OPTIONS);

    return this.orders.getDetail(orderId);
  }
}

function orderNotFound(): DomainError {
  return new DomainError('ORDER_NOT_FOUND', 'Order not found', HttpStatus.NOT_FOUND);
}
