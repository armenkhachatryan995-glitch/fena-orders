import {
  COUNTRIES,
  CURRENCIES,
  type Country,
  type Currency,
  type EmailStatus,
  type Order,
  ORDER_ACTIONS,
  ORDER_STATUSES,
  type OrderAction,
  type OrderCustomer,
  type OrderEmail,
  type OrderRefund,
  type PaymentAttempt,
  type OrderStatus,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';
import { MAX_PAYMENT_ATTEMPTS_SHOWN, type OrderDetailRow } from '../order-detail-select';
import { availableActions, secondsUntilExpiry } from '../order-rules';
import { QuoteCouponDto, QuoteLineDto } from './quote.dto';

/**
 * Only the name. The email identifies the customer everywhere else, so an
 * order, which anyone holding its id can read, must not reveal it.
 */
export class OrderCustomerDto implements OrderCustomer {
  @ApiProperty({ example: 'Alice Carter' })
  name!: string;
}

export class PaymentAttemptDto implements PaymentAttempt {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ['succeeded', 'failed'] })
  outcome!: 'succeeded' | 'failed';

  @ApiProperty({ type: String, nullable: true, example: 'Simulated decline' })
  failureReason!: string | null;

  @ApiProperty()
  createdAt!: Date;
}

export class OrderRefundDto implements OrderRefund {
  @ApiProperty({ enum: ['pending', 'completed'] })
  status!: 'pending' | 'completed';

  @ApiProperty({ example: 37986 })
  amountMinor!: number;

  @ApiProperty()
  requestedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  completedAt!: Date | null;
}

/** The raw send error is not part of it: a mail server error can name internal hosts. */
export class OrderEmailDto implements OrderEmail {
  @ApiProperty({ example: 'order_confirmation' })
  type!: string;

  @ApiProperty({ enum: ['pending', 'sent', 'failed'] })
  status!: EmailStatus;

  @ApiProperty({ example: 1, description: 'Send attempts made so far.' })
  attempts!: number;

  @ApiProperty({ type: Date, nullable: true })
  sentAt!: Date | null;
}

/**
 * A full order. Returned by order creation and by `GET /orders/:id`.
 * All amounts are integer minor units of `currency`, copied at creation.
 */
export class OrderDto implements Order {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({ enum: ORDER_STATUSES })
  status!: OrderStatus;

  @ApiProperty({ enum: PAYMENT_STATUSES })
  paymentStatus!: PaymentStatus;

  @ApiProperty({ type: OrderCustomerDto })
  customer!: OrderCustomerDto;

  @ApiProperty({ enum: CURRENCIES })
  currency!: Currency;

  @ApiProperty({ enum: COUNTRIES })
  deliveryCountry!: Country;

  @ApiProperty({ example: 2000, description: 'VAT rate in basis points (2000 = 20%).' })
  vatRateBps!: number;

  @ApiProperty({ type: QuoteCouponDto, nullable: true })
  coupon!: QuoteCouponDto | null;

  @ApiProperty({ type: [QuoteLineDto] })
  lines!: QuoteLineDto[];

  @ApiProperty({ example: 38635 })
  subtotalMinor!: number;

  @ApiProperty({ example: 6980 })
  discountMinor!: number;

  @ApiProperty({ example: 6331 })
  vatMinor!: number;

  @ApiProperty({ example: 37986 })
  totalMinor!: number;

  @ApiProperty({ description: 'An unpaid order can be paid strictly before this moment.' })
  expiresAt!: Date;

  @ApiProperty({
    example: 540,
    description: 'Seconds left to pay, rounded up. 0 when the order cannot be paid any more.',
  })
  secondsUntilExpiry!: number;

  @ApiProperty({ type: Date, nullable: true })
  paidAt!: Date | null;

  @ApiProperty({
    type: [PaymentAttemptDto],
    description: `Newest first; at most the latest ${MAX_PAYMENT_ATTEMPTS_SHOWN}.`,
  })
  paymentAttempts!: PaymentAttemptDto[];

  @ApiProperty({ type: OrderRefundDto, nullable: true })
  refund!: OrderRefundDto | null;

  @ApiProperty({
    type: [OrderEmailDto],
    description: 'Emails for this order; empty until the order is paid.',
  })
  emails!: OrderEmailDto[];

  @ApiProperty({
    enum: ORDER_ACTIONS,
    isArray: true,
    description: 'What can be done with the order right now. Show only these actions.',
  })
  availableActions!: OrderAction[];

  /**
   * `now` decides the time-dependent fields. Pass the database clock
   * (`databaseNow`), never `new Date()`: see ONE CLOCK in payment-deadline.ts.
   */
  static fromRow(row: OrderDetailRow, now: Date): OrderDto {
    const { couponCode, couponPercentage, couponCategory, ...order } = row;
    // Every attempt is in the list: at most MAX_FAILED_PAYMENT_ATTEMPTS failed
    // and one success, fewer than MAX_PAYMENT_ATTEMPTS_SHOWN.
    const failedPaymentAttempts = row.paymentAttempts.filter(
      (attempt) => attempt.outcome === 'failed',
    ).length;
    const state = { ...row, failedPaymentAttempts };
    return {
      ...order,
      coupon:
        couponCode !== null && couponPercentage !== null
          ? {
              code: couponCode,
              discountPercentage: couponPercentage.toNumber(),
              category: couponCategory,
            }
          : null,
      secondsUntilExpiry: secondsUntilExpiry(state, now),
      availableActions: availableActions(state, now),
    };
  }
}
