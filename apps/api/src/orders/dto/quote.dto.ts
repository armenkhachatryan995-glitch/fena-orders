import { COUNTRIES, CURRENCIES, type Category, type Country, type Currency } from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';
import type { OrderDraft } from '../order-draft.service';

const CATEGORY_VALUES = ['furniture', 'electronics'];

export class QuoteCouponDto {
  @ApiProperty({ example: 'SOFA20' })
  code!: string;

  @ApiProperty({ example: 20, description: 'Discount in percent; may have decimals.' })
  discountPercentage!: number;

  @ApiProperty({ enum: CATEGORY_VALUES, nullable: true, description: 'null = every line.' })
  category!: Category;
}

export class QuoteLineDto {
  @ApiProperty({ example: 'prod_oak_table' })
  productId!: string;

  @ApiProperty({ example: 'Oak Dining Table' })
  productName!: string;

  @ApiProperty({ enum: CATEGORY_VALUES, nullable: true })
  category!: Category;

  @ApiProperty({ example: 34900, description: 'Unit price before VAT, minor units.' })
  unitPriceMinor!: number;

  @ApiProperty({ example: 1 })
  quantity!: number;

  @ApiProperty({ example: 34900, description: 'unitPriceMinor x quantity.' })
  subtotalMinor!: number;

  @ApiProperty({ example: 6980 })
  discountMinor!: number;

  @ApiProperty({ example: 27920, description: 'subtotalMinor - discountMinor.' })
  netMinor!: number;

  @ApiProperty({ example: 5584, description: 'VAT on netMinor, rounded half up per line.' })
  vatMinor!: number;

  @ApiProperty({ example: 33504, description: 'netMinor + vatMinor.' })
  totalMinor!: number;
}

/** Price preview. All amounts are integer minor units of `currency`. */
export class QuoteDto {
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

  static fromDraft(draft: OrderDraft): QuoteDto {
    return {
      currency: draft.currency,
      deliveryCountry: draft.deliveryCountry,
      vatRateBps: draft.vatRateBps,
      coupon: draft.coupon && {
        code: draft.coupon.code,
        discountPercentage: draft.coupon.discountPercentage.toNumber(),
        category: draft.coupon.category,
      },
      lines: draft.lines.map((line) => ({
        productId: line.productId,
        productName: line.productName,
        category: line.category,
        unitPriceMinor: line.unitPriceMinor,
        quantity: line.quantity,
        subtotalMinor: line.subtotalMinor,
        discountMinor: line.discountMinor,
        netMinor: line.netMinor,
        vatMinor: line.vatMinor,
        totalMinor: line.totalMinor,
      })),
      subtotalMinor: draft.subtotalMinor,
      discountMinor: draft.discountMinor,
      vatMinor: draft.vatMinor,
      totalMinor: draft.totalMinor,
    };
  }
}
