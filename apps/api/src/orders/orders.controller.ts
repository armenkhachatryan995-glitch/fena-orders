import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  IDEMPOTENCY_KEY_FORMAT,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKey,
} from '../common/idempotency';
import { CreateOrderService } from './create-order.service';
import { CreateOrderDto, PlaceOrderDto } from './dto/create-order.dto';
import { ListOrdersQueryDto, OrderListDto } from './dto/list-orders.dto';
import { OrderDto } from './dto/order-response';
import { QuoteDto } from './dto/quote.dto';
import { OrderDraftService } from './order-draft.service';
import { OrderQueryService } from './order-query.service';

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly drafts: OrderDraftService,
    private readonly createOrder: CreateOrderService,
    private readonly orders: OrderQueryService,
  ) {}

  @Get()
  @ApiOperation({ summary: "A customer's orders, newest first" })
  @ApiOkResponse({ type: OrderListDto })
  @ApiNotFoundResponse({ description: 'CUSTOMER_NOT_FOUND: no customer with this email.' })
  @ApiUnprocessableEntityResponse({ description: 'VALIDATION_FAILED.' })
  list(@Query() query: ListOrdersQueryDto): Promise<OrderListDto> {
    return this.orders.listForCustomer(query.email, query.page, query.pageSize);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Full order with statuses, payment attempts, refund and email state',
    description:
      '`availableActions` and `secondsUntilExpiry` are computed by the server at the time of ' +
      'the request; clients poll this endpoint instead of deriving them.',
  })
  @ApiOkResponse({ type: OrderDto })
  @ApiNotFoundResponse({ description: 'ORDER_NOT_FOUND.' })
  detail(@Param('id') id: string): Promise<OrderDto> {
    return this.orders.getDetail(id);
  }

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
    description: `Unique per order attempt: ${IDEMPOTENCY_KEY_FORMAT}.`,
  })
  @ApiCreatedResponse({ type: OrderDto, description: 'The order was created.' })
  @ApiOkResponse({ type: OrderDto, description: 'Replay: the order created earlier.' })
  @ApiBadRequestResponse({ description: 'IDEMPOTENCY_KEY_REQUIRED.' })
  @ApiNotFoundResponse({
    description: 'CUSTOMER_NOT_FOUND, PRODUCT_NOT_FOUND or COUPON_NOT_FOUND.',
  })
  @ApiConflictResponse({
    description:
      'OUT_OF_STOCK, COUPON_ALREADY_USED, IDEMPOTENCY_KEY_REUSED, or PRICE_CHANGED (the total ' +
      'differs from `expectedTotalMinor`; `details.totalMinor` is the new one).',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'VALIDATION_FAILED, PRODUCT_NOT_AVAILABLE_IN_CURRENCY, COUPON_EXPIRED or COUPON_NOT_ELIGIBLE.',
  })
  @ApiServiceUnavailableResponse({
    description: 'SERVICE_BUSY: retry with the same key (see Retry-After); a repeat is safe.',
  })
  async create(
    @IdempotencyKey() idempotencyKey: string,
    @Body() body: PlaceOrderDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderDto> {
    const { order, created } = await this.createOrder.create(body, idempotencyKey);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return order;
  }
}
