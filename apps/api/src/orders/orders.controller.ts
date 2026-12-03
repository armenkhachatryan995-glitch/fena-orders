import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CreateOrderDto } from './dto/create-order.dto';
import { QuoteDto } from './dto/quote.dto';
import { OrderDraftService } from './order-draft.service';

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly drafts: OrderDraftService) {}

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
}
