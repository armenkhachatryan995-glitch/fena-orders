import { Injectable } from '@nestjs/common';
import { StockService } from '../catalog/stock.service';
import { PrismaService } from '../prisma/prisma.service';
import { WRITE_TRANSACTION_OPTIONS } from '../prisma/write-transaction';
import { markOrderRefunded, markRefundCompletedIfPending } from './refund-transitions';

/**
 * - `completed`: this call completed the refund.
 * - `not_pending`: it was completed before. Nothing to do, ever.
 * - `not_found`: the order has no refund.
 */
export type RefundOutcome = 'completed' | 'not_pending' | 'not_found';

@Injectable()
export class RefundProcessingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
  ) {}

  /**
   * Completes the pending refund of an order: the refund is `completed`, the
   * order `refunded` and `cancelled`, and the stock of its lines goes back.
   * One transaction, so a failure at any step leaves everything as it was and
   * the retry of the job starts from the beginning.
   *
   * Idempotent, because the job is delivered at least once: the conditional
   * UPDATE of the refund row is the guard. Only the caller it lets through
   * goes on to return stock, so stock is returned exactly once however many
   * times and on however many workers the job runs.
   *
   * By the business rules a refund gives back stock only: the coupon stays
   * used and the customer's counters do not change.
   *
   * Lock order: refund row, then order, then products (in product id order,
   * inside `StockService.release`). Taking the refund row before the order
   * cannot deadlock with the other writers of an order: payment and expiry
   * never touch a refund row, and the refund request creates its row while
   * holding the order, so it never waits for one.
   */
  async complete(orderId: string): Promise<RefundOutcome> {
    return this.prisma.$transaction(async (tx): Promise<RefundOutcome> => {
      if (!(await markRefundCompletedIfPending(tx, orderId))) {
        const existing = await tx.refund.count({ where: { orderId } });
        return existing === 0 ? 'not_found' : 'not_pending';
      }

      if (!(await markOrderRefunded(tx, orderId))) {
        // Cannot happen while refunds are only created by `RefundsService`.
        // Throwing rolls the refund back to pending and leaves the job in the
        // failed list, where the broken state is seen instead of papered over.
        throw new Error(`Order ${orderId} has a pending refund but is not refund_pending`);
      }

      const lines = await tx.orderLine.findMany({
        where: { orderId },
        select: { productId: true, quantity: true },
      });
      await this.stock.release(tx, lines);
      return 'completed';
    }, WRITE_TRANSACTION_OPTIONS);
  }
}
