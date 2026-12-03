import { HttpStatus, Injectable } from '@nestjs/common';
import { DomainError } from '../common/domain-error';
import { PrismaService } from '../prisma/prisma.service';
import { ORDER_DETAIL_SELECT, OrderDto } from './dto/order-response';

/** Read side of orders. */
@Injectable()
export class OrderQueryService {
  constructor(private readonly prisma: PrismaService) {}

  /** The full order, or 404 ORDER_NOT_FOUND. */
  async getDetail(id: string): Promise<OrderDto> {
    const row = await this.prisma.order.findUnique({ where: { id }, select: ORDER_DETAIL_SELECT });
    if (!row) {
      throw new DomainError('ORDER_NOT_FOUND', `Order ${id} not found`, HttpStatus.NOT_FOUND, {
        orderId: id,
      });
    }
    return OrderDto.fromRow(row, new Date());
  }
}
