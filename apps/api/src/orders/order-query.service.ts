import { Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { CatalogService } from '../catalog/catalog.service';
import { PrismaService } from '../prisma/prisma.service';
import type { OrderListDto } from './dto/list-orders.dto';
import { OrderDto } from './dto/order-response';
import { ORDER_DETAIL_SELECT } from './order-detail-select';
import { databaseNow } from '../prisma/database-clock';
import { orderNotFound } from './order-not-found';

/** Read side of orders. */
@Injectable()
export class OrderQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
  ) {}

  /** One page of the customer's orders, newest first. 404 CUSTOMER_NOT_FOUND for an unknown email. */
  async listForCustomer(email: string, page: number, pageSize: number): Promise<OrderListDto> {
    const customer = await this.catalog.requireCustomer(email);
    const where = { customerId: customer.id };

    const [total, rows] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        // Served by the (customerId, createdAt desc) index; id breaks ties.
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          createdAt: true,
          totalMinor: true,
          currency: true,
          status: true,
          paymentStatus: true,
          expiresAt: true,
        },
      }),
    ]);
    // ONE CLOCK, read after the rows, as in `getDetail`.
    const now = await databaseNow(this.prisma);

    // One indexed query for the lines of this page. Not Prisma's `_count`:
    // that joins a GROUP BY over every line in the table, whatever the page.
    const counts = await this.prisma.orderLine.groupBy({
      by: ['orderId'],
      where: { orderId: { in: rows.map((row) => row.id) } },
      _count: { _all: true },
      _sum: { quantity: true },
    });
    const byOrder = new Map(counts.map((count) => [count.orderId, count]));

    return {
      data: rows.map(({ expiresAt, ...row }) => {
        const count = byOrder.get(row.id);
        return {
          ...row,
          // Pending but past the deadline: the expiry has not run yet. The list
          // says the same as the order page instead of "awaiting payment".
          paymentDeadlinePassed: row.paymentStatus === 'pending' && expiresAt <= now,
          itemCount: count?._sum.quantity ?? 0,
          lineCount: count?._count._all ?? 0,
        };
      }),
      meta: { page, pageSize, total },
    };
  }

  /** The full order, or 404 ORDER_NOT_FOUND (also for an id that is not a UUID). */
  async getDetail(id: string): Promise<OrderDto> {
    const row = isUUID(id)
      ? await this.prisma.order.findUnique({ where: { id }, select: ORDER_DETAIL_SELECT })
      : null;
    if (!row) throw orderNotFound();
    // The database clock, read after the row: "now" is then never earlier than
    // the state it is compared with, so an order whose deadline passed while
    // it was being read is not shown as payable.
    return OrderDto.fromRow(row, await databaseNow(this.prisma));
  }
}
