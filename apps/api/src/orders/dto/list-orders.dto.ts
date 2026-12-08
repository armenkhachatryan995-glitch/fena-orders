import {
  CURRENCIES,
  type Currency,
  type OrderList,
  type PageMeta,
  type OrderSummary,
  ORDER_STATUSES,
  type OrderStatus,
  PAYMENT_STATUSES,
  type PaymentStatus,
} from '@fena/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { EmailQueryDto } from '../../catalog/dto/email-query.dto';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
/** Keeps the SQL offset small enough to be meaningful (and inside an integer). */
const MAX_PAGE = 100_000;

export class ListOrdersQueryDto extends EmailQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE)
  page: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize: number = DEFAULT_PAGE_SIZE;
}

/** One row of the order list. The full order is at `GET /orders/:id`. */
export class OrderSummaryDto implements OrderSummary {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({ example: 37986, description: 'Order total including VAT, minor units.' })
  totalMinor!: number;

  @ApiProperty({ enum: CURRENCIES })
  currency!: Currency;

  @ApiProperty({ enum: ORDER_STATUSES })
  status!: OrderStatus;

  @ApiProperty({ enum: PAYMENT_STATUSES })
  paymentStatus!: PaymentStatus;

  @ApiProperty({
    description:
      'True while the order is still `pending` but its deadline has passed on the server clock: ' +
      'it cannot be paid and is about to be marked expired.',
  })
  paymentDeadlinePassed!: boolean;

  @ApiProperty({ example: 4, description: 'Number of units in the order (sum of quantities).' })
  itemCount!: number;

  @ApiProperty({ example: 2, description: 'Number of lines (distinct products) in the order.' })
  lineCount!: number;
}

export class PageMetaDto implements PageMeta {
  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: DEFAULT_PAGE_SIZE })
  pageSize!: number;

  @ApiProperty({ example: 42, description: 'Orders of this customer in total.' })
  total!: number;
}

export class OrderListDto implements OrderList {
  @ApiProperty({ type: [OrderSummaryDto] })
  data!: OrderSummaryDto[];

  @ApiProperty({ type: PageMetaDto })
  meta!: PageMetaDto;
}
