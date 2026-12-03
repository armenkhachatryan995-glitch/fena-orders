import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { OrderDto, PaymentAttemptDto } from '../../orders/dto/order-response';

export const PAYMENT_REQUEST_OUTCOMES = ['succeed', 'fail'] as const;
export type PaymentRequestOutcome = (typeof PAYMENT_REQUEST_OUTCOMES)[number];

/** Body of `POST /orders/:id/payments`. */
export class PayDto {
  @ApiProperty({
    enum: PAYMENT_REQUEST_OUTCOMES,
    description: 'The result the simulated payment provider should return.',
  })
  @IsIn(PAYMENT_REQUEST_OUTCOMES)
  outcome!: PaymentRequestOutcome;
}

/** The recorded attempt together with the order as it is after the attempt. */
export class PaymentResultDto {
  @ApiProperty({ type: OrderDto })
  order!: OrderDto;

  @ApiProperty({ type: PaymentAttemptDto })
  attempt!: PaymentAttemptDto;
}
