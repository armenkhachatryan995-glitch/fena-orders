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

export const MAX_ORDER_ITEMS = 50;
export const MAX_ITEM_QUANTITY = 999;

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
    description: 'Entries with the same product are merged by summing their quantities.',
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
    description: 'One of the customer coupons.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  couponCode?: string | null;
}
