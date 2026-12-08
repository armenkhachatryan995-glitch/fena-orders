import {
  CATEGORIES,
  COUNTRIES,
  CURRENCIES,
  type Category,
  type Country,
  type Currency,
} from '@fena/shared';
import {
  COUPON_UNUSABLE_REASONS,
  type Coupon,
  type CouponUnusableReason,
  type Customer,
} from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';

export class CouponDto implements Coupon {
  @ApiProperty({ example: 'SOFA20' })
  code!: string;

  @ApiProperty({ example: 5.5, description: 'Discount in percent; may have decimals.' })
  discountPercentage!: number;

  @ApiProperty({
    enum: CATEGORIES,
    nullable: true,
    description: 'Only lines of this category are discounted. null = every line.',
  })
  category!: Category;

  @ApiProperty({ description: 'Whether the coupon can be applied to a new order.' })
  usable!: boolean;

  @ApiProperty({ enum: COUPON_UNUSABLE_REASONS, nullable: true })
  reason!: CouponUnusableReason | null;
}

export class CustomerLookupDto implements Customer {
  @ApiProperty({ example: 'Alice Carter' })
  name!: string;

  @ApiProperty({ example: 'alice@example.test' })
  email!: string;

  @ApiProperty({ enum: COUNTRIES })
  deliveryCountry!: Country;

  @ApiProperty({ enum: CURRENCIES })
  orderCurrency!: Currency;

  @ApiProperty({ example: 2000, description: 'VAT rate in basis points (2000 = 20%).' })
  vatRateBps!: number;

  @ApiProperty({ type: [CouponDto] })
  coupons!: CouponDto[];
}
