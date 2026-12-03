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
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { NormalizeEmail } from '../../common/normalize-email';
import { MAX_ITEM_QUANTITY, MAX_ORDER_ITEMS, normalizeCouponCode } from '../order-input';

export class OrderItemDto {
  @ApiProperty({ example: 'prod_oak_table' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  productId!: string;

  @ApiProperty({ example: 1, minimum: 1, maximum: MAX_ITEM_QUANTITY })
  @IsInt()
  @Min(1)
  @Max(MAX_ITEM_QUANTITY)
  quantity!: number;
}

/** Body of both `POST /orders/quote` and `POST /orders`. */
export class CreateOrderDto {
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
  couponCode?: string | null;
}
