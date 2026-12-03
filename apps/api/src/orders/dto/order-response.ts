import {
  COUNTRIES,
  CURRENCIES,
  type Country,
  type Currency,
  type OrderStatus,
  type PaymentStatus,
} from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import {
  ORDER_ACTIONS,
  type OrderAction,
  availableActions,
  secondsUntilExpiry,
} from '../order-rules';
import { QuoteCouponDto, QuoteLineDto } from './quote.dto';

export const ORDER_STATUSES: OrderStatus[] = ['open', 'confirmed', 'cancelled'];
export const PAYMENT_STATUSES: PaymentStatus[] = [
  'pending',
  'paid',
  'expired',
  'refund_pending',
  'refunded',
];

/** Latest payment attempts shown on an order. */
export const MAX_PAYMENT_ATTEMPTS_SHOWN = 20;

/** The columns a `PaymentAttemptDto` is built from. */
export const PAYMENT_ATTEMPT_SELECT = {
  id: true,
  outcome: true,
  failureReason: true,
  createdAt: true,
} satisfies Prisma.PaymentAttemptSelect;

/** The columns an `OrderDto` is built from. Nothing else is read. */
export const ORDER_DETAIL_SELECT = {
  id: true,
  createdAt: true,
  status: true,
  paymentStatus: true,
  currency: true,
  deliveryCountry: true,
  vatRateBps: true,
  couponCode: true,
  couponPercentage: true,
  couponCategory: true,
  subtotalMinor: true,
  discountMinor: true,
  vatMinor: true,
  totalMinor: true,
  expiresAt: true,
  paidAt: true,
  customer: { select: { name: true, email: true } },
  lines: {
    orderBy: { position: 'asc' },
    select: {
      productId: true,
      productName: true,
      category: true,
      unitPriceMinor: true,
      quantity: true,
      subtotalMinor: true,
      discountMinor: true,
      netMinor: true,
      vatMinor: true,
      totalMinor: true,
    },
  },
  paymentAttempts: {
    orderBy: { createdAt: 'desc' },
    take: MAX_PAYMENT_ATTEMPTS_SHOWN,
    select: PAYMENT_ATTEMPT_SELECT,
  },
  refund: { select: { status: true, amountMinor: true, requestedAt: true, completedAt: true } },
  emails: {
    orderBy: { type: 'asc' },
    select: { type: true, status: true, attempts: true, sentAt: true, lastError: true },
  },
} satisfies Prisma.OrderSelect;

export type OrderDetailRow = Prisma.OrderGetPayload<{ select: typeof ORDER_DETAIL_SELECT }>;

export class OrderCustomerDto {
  @ApiProperty({ example: 'Alice Carter' })
  name!: string;

  @ApiProperty({ example: 'alice@example.test' })
  email!: string;
}

export class PaymentAttemptDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: ['succeeded', 'failed'] })
  outcome!: 'succeeded' | 'failed';

  @ApiProperty({ type: String, nullable: true, example: 'Simulated decline' })
  failureReason!: string | null;

  @ApiProperty()
  createdAt!: Date;
}

export class OrderRefundDto {
  @ApiProperty({ enum: ['pending', 'completed'] })
  status!: 'pending' | 'completed';

  @ApiProperty({ example: 37986 })
  amountMinor!: number;

  @ApiProperty()
  requestedAt!: Date;

  @ApiProperty({ type: Date, nullable: true })
  completedAt!: Date | null;
}

export class OrderEmailDto {
  @ApiProperty({ example: 'order_confirmation' })
  type!: string;

  @ApiProperty({ enum: ['pending', 'sent', 'failed'] })
  status!: 'pending' | 'sent' | 'failed';

  @ApiProperty({ example: 1, description: 'Send attempts made so far.' })
  attempts!: number;

  @ApiProperty({ type: Date, nullable: true })
  sentAt!: Date | null;

  @ApiProperty({ type: String, nullable: true, description: 'Why the last attempt failed.' })
  lastError!: string | null;
}

/**
 * A full order. Returned by order creation and by `GET /orders/:id`.
 * All amounts are integer minor units of `currency`, copied at creation.
 */
export class OrderDto {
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

  /** `now` decides the time-dependent fields; pass one value per request. */
  static fromRow(row: OrderDetailRow, now: Date): OrderDto {
    const { couponCode, couponPercentage, couponCategory, ...order } = row;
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
      secondsUntilExpiry: secondsUntilExpiry(row, now),
      availableActions: availableActions(row, now),
    };
  }
}
