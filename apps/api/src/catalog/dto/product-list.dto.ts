import { CATEGORIES, CURRENCIES, type Category, type Currency } from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';

export const PRODUCT_NOT_ORDERABLE_REASONS = [
  'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
  'OUT_OF_STOCK',
] as const;
export type ProductNotOrderableReason = (typeof PRODUCT_NOT_ORDERABLE_REASONS)[number];

export class ProductDto {
  @ApiProperty({ example: 'prod_headphones' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  shortDescription!: string;

  @ApiProperty({ enum: CATEGORIES, nullable: true })
  category!: Category;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 8999,
    description: 'Unit price before VAT in minor units; null when not sold in this currency.',
  })
  priceMinor!: number | null;

  @ApiProperty({ example: 30 })
  inStock!: number;

  @ApiProperty({ description: 'True when out of stock but still sold (ships later).' })
  backorder!: boolean;

  @ApiProperty({
    description:
      'True when the product is sold beyond its stock, whether or not it has stock now. ' +
      'When false, the quantity of an order is limited by `inStock`.',
  })
  backorderAllowed!: boolean;

  @ApiProperty()
  orderable!: boolean;

  @ApiProperty({ enum: PRODUCT_NOT_ORDERABLE_REASONS, nullable: true })
  reason!: ProductNotOrderableReason | null;
}

export class ProductListDto {
  @ApiProperty({ enum: CURRENCIES, description: 'Currency of every `priceMinor` in the list.' })
  currency!: Currency;

  @ApiProperty({ type: [ProductDto] })
  products!: ProductDto[];
}
