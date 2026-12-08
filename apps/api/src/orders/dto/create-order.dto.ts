import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { NormalizeEmail } from '../../common/normalize-email';
import {
  type BasketItem,
  MAX_ITEM_QUANTITY,
  MAX_ORDER_ITEMS,
  type OrderRequest,
  type PlaceOrderRequest,
} from '@fena/shared';
import { normalizeCouponCode, TOKEN_FORMAT, TOKEN_PATTERN } from '../order-input';

export class OrderItemDto implements BasketItem {
  @ApiProperty({ example: 'prod_oak_table', maxLength: 100, pattern: TOKEN_PATTERN.source })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(TOKEN_PATTERN, { message: `productId may only contain ${TOKEN_FORMAT}` })
  productId!: string;

  @ApiProperty({ example: 1, minimum: 1, maximum: MAX_ITEM_QUANTITY })
  @IsInt()
  @Min(1)
  @Max(MAX_ITEM_QUANTITY)
  quantity!: number;
}

/** Body of both `POST /orders/quote` and `POST /orders`. */
export class CreateOrderDto implements OrderRequest {
  @ApiProperty({
    example: 'alice@example.test',
    description: 'Identifies the customer. Letter case and surrounding spaces are ignored.',
  })
  @NormalizeEmail()
  @IsEmail()
  email!: string;

  @ApiProperty({
    type: [OrderItemDto],
    minItems: 1,
    maxItems: MAX_ORDER_ITEMS,
    description:
      'Entries with the same product are merged by summing their quantities; ' +
      `the merged quantity must not exceed ${MAX_ITEM_QUANTITY}.`,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ORDER_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => OrderItemDto)
  items!: OrderItemDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'SOFA20',
    description: 'One of the customer coupons. Letter case and surrounding spaces are ignored.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? normalizeCouponCode(value) : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(TOKEN_PATTERN, { message: `couponCode may only contain ${TOKEN_FORMAT}` })
  couponCode?: string | null;
}

/** Body of `POST /orders`: the quote's body, plus the total the customer agreed to. */
export class PlaceOrderDto extends CreateOrderDto implements PlaceOrderRequest {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    example: 37986,
    description:
      'The total (minor units) of the quote the customer saw. When given and the order would ' +
      'cost something else, the order is refused with 409 PRICE_CHANGED and nothing is reserved.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedTotalMinor?: number | null;
}
