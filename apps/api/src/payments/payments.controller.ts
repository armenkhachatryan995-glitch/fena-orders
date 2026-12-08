import { MAX_FAILED_PAYMENT_ATTEMPTS } from '@fena/shared';
import { Body, Controller, HttpStatus, Param, Post, Res } from '@nestjs/common';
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
import { PayDto, PaymentResultDto } from './dto/pay.dto';
import { PaymentsService } from './payments.service';

@ApiTags('payments')
@Controller('orders/:id/payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  @ApiOperation({
    summary: 'Simulate a payment for an order',
    description:
      'Records a payment attempt with the requested outcome. A success marks the order paid ' +
      'and confirmed; a failure leaves it pending, to be retried until it expires. Safe to ' +
      'retry: a repeated request with the same Idempotency-Key returns the attempt recorded ' +
      'the first time (200). The confirmation email is sent later by the worker.',
  })
  @ApiHeader({
    name: IDEMPOTENCY_KEY_HEADER,
    required: true,
    description: `Unique per payment attempt: ${IDEMPOTENCY_KEY_FORMAT}.`,
  })
  @ApiCreatedResponse({ type: PaymentResultDto, description: 'The attempt was recorded.' })
  @ApiOkResponse({ type: PaymentResultDto, description: 'Replay: the attempt recorded earlier.' })
  @ApiBadRequestResponse({ description: 'IDEMPOTENCY_KEY_REQUIRED.' })
  @ApiNotFoundResponse({ description: 'ORDER_NOT_FOUND.' })
  @ApiConflictResponse({
    description:
      'ORDER_EXPIRED, ORDER_NOT_PAYABLE, IDEMPOTENCY_KEY_REUSED, or TOO_MANY_PAYMENT_ATTEMPTS ' +
      `(the order had ${MAX_FAILED_PAYMENT_ATTEMPTS} failed attempts and cannot be paid any more).`,
  })
  @ApiUnprocessableEntityResponse({ description: 'VALIDATION_FAILED.' })
  @ApiServiceUnavailableResponse({
    description: 'SERVICE_BUSY: retry with the same key (see Retry-After); a repeat is safe.',
  })
  async pay(
    @Param('id') orderId: string,
    @IdempotencyKey() idempotencyKey: string,
    @Body() body: PayDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<PaymentResultDto> {
    const { created, ...result } = await this.payments.pay(orderId, body.outcome, idempotencyKey);
    response.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return result;
  }
}
