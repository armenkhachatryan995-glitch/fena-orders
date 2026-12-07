import { Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { OrderDto } from '../orders/dto/order-response';
import { RefundsService } from './refunds.service';

@ApiTags('refunds')
@Controller('orders/:id/refund')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Request a full refund of a paid order',
    description:
      'Accepts the refund and returns the order with `paymentStatus: refund_pending`. The ' +
      'worker completes it in the background: the order becomes `refunded` and `cancelled` ' +
      'and its stock is returned; poll `GET /orders/:id` for that. Refunds are always for the ' +
      'full amount, once per order. No Idempotency-Key: a repeated request is answered with ' +
      '409 and changes nothing.',
  })
  @ApiAcceptedResponse({ type: OrderDto, description: 'The refund was accepted.' })
  @ApiNotFoundResponse({ description: 'ORDER_NOT_FOUND.' })
  @ApiConflictResponse({
    description:
      'ORDER_NOT_REFUNDABLE: the order is not paid, or its refund was already requested.',
  })
  @ApiServiceUnavailableResponse({
    description:
      'SERVICE_BUSY: retry (see Retry-After). A repeat is safe: if the first request went through, it answers 409 "A refund was already requested".',
  })
  request(@Param('id') orderId: string): Promise<OrderDto> {
    return this.refunds.request(orderId);
  }
}
