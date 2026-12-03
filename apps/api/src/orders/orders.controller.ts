import { Body, Controller, HttpCode, HttpStatus, Post, Res } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { IDEMPOTENCY_KEY_HEADER, IdempotencyKey } from '../common/idempotency';
import { CreateOrderService } from './create-order.service';
import { CreateOrderDto } from './dto/create-order.dto';
import { OrderDto } from './dto/order-response';
import { QuoteDto } from './dto/quote.dto';
import { OrderDraftService } from './order-draft.service';

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly drafts: OrderDraftService,
    private readonly createOrder: CreateOrderService,
  ) {}

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Price preview for a basket',
    description:
      'Validates the request exactly like order creation and returns the price breakdown. ' +
      'Saves nothing and reserves neither stock nor the coupon.',
  })
  @ApiOkResponse({ type: QuoteDto })
  @ApiNotFoundResponse({
    description: 'CUSTOMER_NOT_FOUND, PRODUCT_NOT_FOUND or COUPON_NOT_FOUND.',
  })
  @ApiConflictResponse({ description: 'OUT_OF_STOCK or COUPON_ALREADY_USED.' })
  @ApiUnprocessableEntityResponse({
    description:
      'VALIDATION_FAILED, PRODUCT_NOT_AVAILABLE_IN_CURRENCY, COUPON_EXPIRED or COUPON_NOT_ELIGIBLE.',
  })
  async quote(@Body() body: CreateOrderDto): Promise<QuoteDto> {
    return QuoteDto.fromDraft(await this.drafts.quote(body));
  }

  @Post()
  @ApiOperation({
    summary: 'Create an order',
    description:
      'Reserves stock and the coupon and starts the payment window. Safe to retry: a repeated ' +
      'request with the same Idempotency-Key returns the order created the first time (200).',
  })
  @ApiHeader({
    name: IDEMPOTENCY_KEY_HEADER,
    required: true,
    description: 'Unique per order attempt: 8 to 128 letters, digits, "_" or "-" (a UUID fits).',
  })
  @ApiCreatedResponse({ type: OrderDto, description: 'The order was created.' })
  @ApiOkResponse({ type: OrderDto, description: 'Replay: the order created earlier.' })
  @ApiBadRequestResponse({ description: 'IDEMPOTENCY_KEY_REQUIRED.' })
  @ApiNotFoundResponse({
    description: 'CUSTOMER_NOT_FOUND, PRODUCT_NOT_FOUND or COUPON_NOT_FOUND.',
  })
  @ApiConflictResponse({
    description: 'OUT_OF_STOCK, COUPON_ALREADY_USED or IDEMPOTENCY_KEY_REUSED.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'VALIDATION_FAILED, PRODUCT_NOT_AVAILABLE_IN_CURRENCY, COUPON_EXPIRED or COUPON_NOT_ELIGIBLE.',
  })
  async create(
    @IdempotencyKey() idempotencyKey: string,
    @Body() body: CreateOrderDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderDto> {
    const { order, created } = await this.createOrder.create(body, idempotencyKey);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return order;
  }
}
