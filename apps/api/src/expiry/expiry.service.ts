import { Injectable } from '@nestjs/common';
import { StockService } from '../catalog/stock.service';
import { lockPaymentState, markExpiredIfOverdue } from '../orders/payment-deadline';
import { PrismaService } from '../prisma/prisma.service';
import { WRITE_TRANSACTION_OPTIONS } from '../prisma/write-transaction';

/**
 * - `expired`: this call expired the order.
 * - `not_due`: still pending and the deadline has not passed on the database
 *   clock. The caller should try again in `remainingMs`.
 * - `not_pending`: paid, refunded or already expired. Nothing to do, ever.
 * - `not_found`: no such order.
 */
export type ExpiryOutcome = 'expired' | 'not_due' | 'not_pending' | 'not_found';

export type ExpiryResult =
  | { outcome: 'expired' | 'not_pending' | 'not_found' }
  /**
   * `remainingMs` is the time to the deadline measured on the database clock.
   * A duration, so the caller can wait it out on its own clock even when that
   * clock disagrees with the database about what time it is.
   */
  | { outcome: 'not_due'; remainingMs: number };

@Injectable()
export class ExpiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
  ) {}

  /**
   * Expires the order if it is unpaid and past its deadline, and undoes what
   * creating it reserved: stock goes back, the coupon is free again and the
   * customer's abandoned counter goes up. All in one transaction.
   *
   * Idempotent and safe to call from anywhere at any time (delayed job,
   * sweep, several workers): the conditional UPDATE lets exactly one caller
   * through, and it is the mirror of the payment's condition, so an order is
   * never both paid and expired (see payment-deadline.ts).
   */
  async expireOrder(orderId: string): Promise<ExpiryResult> {
    return this.prisma.$transaction(async (tx): Promise<ExpiryResult> => {
      const expired = await markExpiredIfOverdue(tx, orderId);
      if (!expired) {
        const state = await lockPaymentState(tx, orderId);
        if (!state) return { outcome: 'not_found' };
        if (state.paymentStatus !== 'pending') return { outcome: 'not_pending' };
        return { outcome: 'not_due', remainingMs: state.msUntilDeadline };
      }

      const lines = await tx.orderLine.findMany({
        where: { orderId },
        select: { productId: true, quantity: true },
      });
      await this.stock.release(tx, lines);
      // `usedAt: null` is belt and braces: a paid order never gets here.
      await tx.discountCoupon.updateMany({
        where: { reservedByOrderId: orderId, usedAt: null },
        data: { reservedByOrderId: null },
      });
      await tx.customer.update({
        where: { id: expired.customerId },
        data: { abandonedOrdersCount: { increment: 1 } },
        select: { id: true },
      });
      return { outcome: 'expired' };
    }, WRITE_TRANSACTION_OPTIONS);
  }
}
