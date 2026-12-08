import {
  PAYMENT_REQUEST_OUTCOMES,
  type PaymentRequest,
  type PaymentRequestOutcome,
  type PaymentResult,
} from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { OrderDto, PaymentAttemptDto } from '../../orders/dto/order-response';

/** Body of `POST /orders/:id/payments`. */
export class PayDto implements PaymentRequest {
  @ApiProperty({
    enum: PAYMENT_REQUEST_OUTCOMES,
    description: 'The result the simulated payment provider should return.',
  })
  @IsIn(PAYMENT_REQUEST_OUTCOMES)
  outcome!: PaymentRequestOutcome;
}

/** The recorded attempt together with the order as it is after the attempt. */
export class PaymentResultDto implements PaymentResult {
  @ApiProperty({ type: OrderDto })
  order!: OrderDto;

  @ApiProperty({ type: PaymentAttemptDto })
  attempt!: PaymentAttemptDto;
}
