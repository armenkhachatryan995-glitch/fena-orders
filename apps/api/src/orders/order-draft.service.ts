import { type Category, type Country, type Currency, VAT_RATE_BPS } from '@fena/shared';
import { HttpStatus, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CatalogService, type CustomerSummary } from '../catalog/catalog.service';
import { couponUnusableReason } from '../catalog/coupon-rules';
import { canFulfil, priceFor } from '../catalog/product-rules';
import { DomainError } from '../common/domain-error';
import type { DbClient } from '../prisma/db-client';
import { PrismaService } from '../prisma/prisma.service';
import { type NormalizedOrderInput, type OrderInput, normalizeOrderInput } from './order-input';
import { type PricedLine, priceOrder } from './pricing';

export interface DraftCoupon {
  id: string;
  code: string;
  discountPercentage: Prisma.Decimal;
  category: Category;
}

export interface DraftLine extends PricedLine {
  /** Snapshot of the product name at pricing time. */
  productName: string;
  /** Stock as read while building the draft. Advisory: nothing is reserved. */
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
}

/** A validated, priced order that has not been saved. */
export interface OrderDraft {
  customer: CustomerSummary;
  currency: Currency;
  deliveryCountry: Country;
  vatRateBps: number;
  coupon: DraftCoupon | null;
  /** One line per product, in the order the products first appear in the request. */
  lines: DraftLine[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

/** Money columns are 32-bit integers. */
const MAX_AMOUNT_MINOR = 2_147_483_647;

/** 409 OUT_OF_STOCK listing every line that cannot be fulfilled. */
export function outOfStock(
  lines: { productId: string; productName: string; requested: number; available: number }[],
): DomainError {
  return new DomainError(
    'OUT_OF_STOCK',
    `Not enough stock for ${lines.map((line) => line.productName).join(', ')}`,
    HttpStatus.CONFLICT,
    {
      items: lines.map(({ productId, requested, available }) => ({
        productId,
        requested,
        available: Math.max(available, 0),
      })),
    },
  );
}

/** A draft line before pricing. */
type DraftProduct = Omit<
  DraftLine,
  'subtotalMinor' | 'discountMinor' | 'netMinor' | 'vatMinor' | 'totalMinor'
>;

/**
 * The single place that turns an order request into a validated, priced draft.
 * Quote and create both use it, so they cannot disagree.
 */
@Injectable()
export class OrderDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogService,
  ) {}

  /** Price preview: builds the draft and checks stock. Saves and reserves nothing. */
  async quote(input: OrderInput): Promise<OrderDraft> {
    const draft = await this.build(input, this.prisma);
    this.assertStockAvailable(draft);
    return draft;
  }

  /**
   * Validates customer, products, prices and coupon, then prices the order.
   * `db` is the `PrismaService` or the client of the caller's transaction.
   * Stock is not checked here: see `assertStockAvailable` for the advisory
   * check; order creation guards stock with its own conditional update.
   */
  async build(input: OrderInput, db: DbClient): Promise<OrderDraft> {
    return this.buildNormalized(normalizeOrderInput(input), db);
  }

  /** `build` for a request that is already in canonical form. */
  async buildNormalized(input: NormalizedOrderInput, db: DbClient): Promise<OrderDraft> {
    const customer = await this.catalog.requireCustomer(input.email, db);
    const currency = customer.orderCurrency;
    const deliveryCountry = customer.deliveryCountry;
    const vatRateBps = VAT_RATE_BPS[deliveryCountry];

    const products = await this.loadProducts(input.items, currency, db);
    const coupon = input.couponCode
      ? await this.loadCoupon(customer.id, input.couponCode, db)
      : null;

    const priced = priceOrder({
      lines: products,
      vatRateBps,
      coupon: coupon && {
        // Converted to basis points as a Decimal, so 5.50% is exactly 550.
        bps: coupon.discountPercentage.mul(100).toNumber(),
        category: coupon.category,
      },
    });
    if (coupon && !priced.couponApplied) {
      throw new DomainError(
        'COUPON_NOT_ELIGIBLE',
        `Coupon ${coupon.code} does not apply to any product in this order`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { couponCode: coupon.code, category: coupon.category },
      );
    }

    // Every amount of the order is at most one of these two.
    if (Math.max(priced.subtotalMinor, priced.totalMinor) > MAX_AMOUNT_MINOR) {
      throw new DomainError(
        'VALIDATION_FAILED',
        'Order amount is too large',
        HttpStatus.UNPROCESSABLE_ENTITY,
        [{ field: 'items', messages: [`order amount must not exceed ${MAX_AMOUNT_MINOR}`] }],
      );
    }

    return {
      customer,
      currency,
      deliveryCountry,
      vatRateBps,
      coupon,
      lines: priced.lines,
      subtotalMinor: priced.subtotalMinor,
      discountMinor: priced.discountMinor,
      vatMinor: priced.vatMinor,
      totalMinor: priced.totalMinor,
    };
  }

  /** Advisory stock check against the stock read by `build`. Reserves nothing. */
  assertStockAvailable(draft: OrderDraft): void {
    const short = draft.lines.filter((line) => !canFulfil(line, line.quantity));
    if (short.length > 0) {
      throw outOfStock(
        short.map((line) => ({ ...line, requested: line.quantity, available: line.inStock })),
      );
    }
  }

  private async loadProducts(
    items: NormalizedOrderInput['items'],
    currency: Currency,
    db: DbClient,
  ): Promise<DraftProduct[]> {
    // Bounded: the request DTO allows at most 50 items.
    const rows = await db.product.findMany({
      where: { id: { in: items.map((item) => item.productId) } },
      select: {
        id: true,
        name: true,
        category: true,
        inStock: true,
        allowSellingWhenOutOfStock: true,
        gbpMinor: true,
        eurMinor: true,
      },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));

    return items.map(({ productId, quantity }) => {
      const product = byId.get(productId);
      if (!product) {
        throw new DomainError(
          'PRODUCT_NOT_FOUND',
          `Product ${productId} does not exist`,
          HttpStatus.NOT_FOUND,
          { productId },
        );
      }
      const unitPriceMinor = priceFor(product, currency);
      if (unitPriceMinor === null) {
        throw new DomainError(
          'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
          `${product.name} is not sold in ${currency}`,
          HttpStatus.UNPROCESSABLE_ENTITY,
          { productId, currency },
        );
      }
      return {
        productId,
        productName: product.name,
        category: product.category,
        unitPriceMinor,
        quantity,
        inStock: product.inStock,
        allowSellingWhenOutOfStock: product.allowSellingWhenOutOfStock,
      };
    });
  }

  private async loadCoupon(customerId: string, code: string, db: DbClient): Promise<DraftCoupon> {
    // Looked up by owner and code together: another customer's coupon is "not found".
    const row = await db.discountCoupon.findUnique({
      where: { customerId_code: { customerId, code } },
      select: {
        id: true,
        code: true,
        discountPercentage: true,
        category: true,
        expired: true,
        usedAt: true,
        reservedByOrderId: true,
      },
    });
    if (!row) {
      throw new DomainError('COUPON_NOT_FOUND', `Coupon ${code} not found`, HttpStatus.NOT_FOUND, {
        couponCode: code,
      });
    }

    const reason = couponUnusableReason(row);
    if (reason === 'expired') {
      throw new DomainError(
        'COUPON_EXPIRED',
        `Coupon ${code} has expired`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { couponCode: code },
      );
    }
    if (reason !== null) {
      throw new DomainError(
        'COUPON_ALREADY_USED',
        reason === 'used'
          ? `Coupon ${code} has already been used`
          : `Coupon ${code} is held by another unpaid order`,
        HttpStatus.CONFLICT,
        { couponCode: code },
      );
    }

    const { id, discountPercentage, category } = row;
    return { id, code: row.code, discountPercentage, category };
  }
}
