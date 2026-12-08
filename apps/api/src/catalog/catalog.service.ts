import { type Country, type Currency, VAT_RATE_BPS } from '@fena/shared';
import { HttpStatus, Injectable } from '@nestjs/common';
import { DomainError } from '../common/domain-error';
import { normalizeEmail } from '../common/normalize-email';
import type { DbClient } from '../prisma/db-client';
import { PrismaService } from '../prisma/prisma.service';
import { couponUnusableReason } from './coupon-rules';
import type { CustomerLookupDto } from './dto/customer-lookup.dto';
import type { ProductDto, ProductListDto } from './dto/product-list.dto';
import { canFulfil, priceFor } from './product-rules';

export interface CustomerSummary {
  id: string;
  name: string;
  email: string;
  deliveryCountry: Country;
  orderCurrency: Currency;
}

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /** Finds the customer by email or throws 404 CUSTOMER_NOT_FOUND. */
  async requireCustomer(email: string, db: DbClient = this.prisma): Promise<CustomerSummary> {
    const customer = await db.customer.findUnique({
      where: { email: normalizeEmail(email) },
      select: { id: true, name: true, email: true, deliveryCountry: true, orderCurrency: true },
    });
    if (!customer) {
      throw new DomainError(
        'CUSTOMER_NOT_FOUND',
        'No customer with this email',
        HttpStatus.NOT_FOUND,
      );
    }
    return customer;
  }

  async lookupCustomer(email: string): Promise<CustomerLookupDto> {
    const customer = await this.requireCustomer(email);
    const coupons = await this.prisma.discountCoupon.findMany({
      where: { customerId: customer.id },
      select: {
        code: true,
        discountPercentage: true,
        category: true,
        expired: true,
        usedAt: true,
        reservedByOrderId: true,
      },
      orderBy: { code: 'asc' },
    });

    return {
      name: customer.name,
      email: customer.email,
      deliveryCountry: customer.deliveryCountry,
      orderCurrency: customer.orderCurrency,
      vatRateBps: VAT_RATE_BPS[customer.deliveryCountry],
      coupons: coupons.map((coupon) => {
        const reason = couponUnusableReason(coupon);
        return {
          code: coupon.code,
          discountPercentage: coupon.discountPercentage.toNumber(),
          category: coupon.category,
          usable: reason === null,
          reason,
        };
      }),
    };
  }

  async listProducts(email: string): Promise<ProductListDto> {
    const { orderCurrency } = await this.requireCustomer(email);
    // The catalog is a small fixed set (seed data); no pagination needed.
    const products = await this.prisma.product.findMany({
      select: {
        id: true,
        name: true,
        shortDescription: true,
        category: true,
        inStock: true,
        allowSellingWhenOutOfStock: true,
        gbpMinor: true,
        eurMinor: true,
      },
      orderBy: { name: 'asc' },
    });

    return {
      currency: orderCurrency,
      products: products.map((product): ProductDto => {
        const priceMinor = priceFor(product, orderCurrency);
        const available = canFulfil(product, 1);
        return {
          id: product.id,
          name: product.name,
          shortDescription: product.shortDescription,
          category: product.category,
          priceMinor,
          inStock: product.inStock,
          backorder: available && product.inStock <= 0,
          // The rule itself, not today's state: a client needs it to know
          // whether `inStock` limits the quantity (see canFulfil).
          backorderAllowed: product.allowSellingWhenOutOfStock,
          orderable: priceMinor !== null && available,
          reason:
            priceMinor === null
              ? 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY'
              : available
                ? null
                : 'OUT_OF_STOCK',
        };
      }),
    };
  }
}
