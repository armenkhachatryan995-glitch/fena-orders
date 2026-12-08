import type { Customer, Order, ProductList, Quote } from '../api/types';

export const ALICE: Customer = {
  name: 'Alice Carter',
  email: 'alice@example.test',
  deliveryCountry: 'GB',
  orderCurrency: 'GBP',
  vatRateBps: 2000,
  coupons: [
    { code: 'WELCOME10', discountPercentage: 10, category: null, usable: true, reason: null },
    { code: 'OLD50', discountPercentage: 50, category: null, usable: false, reason: 'expired' },
  ],
};

export const PRODUCTS: ProductList = {
  currency: 'GBP',
  products: [
    {
      id: 'prod_desk_lamp',
      name: 'Desk Lamp',
      shortDescription: 'Adjustable LED lamp with a warm light.',
      category: null,
      priceMinor: 2450,
      inStock: 40,
      backorder: false,
      backorderAllowed: false,
      orderable: true,
      reason: null,
    },
    {
      id: 'prod_last_armchair',
      name: 'Reading Armchair',
      shortDescription: 'Display model, a single unit left.',
      category: 'furniture',
      priceMinor: 25900,
      inStock: 1,
      backorder: false,
      backorderAllowed: false,
      orderable: true,
      reason: null,
    },
  ],
};

/** A quote whose only meaningful field for a test is usually the total. */
export function quoteWithTotal(totalMinor: number): Quote {
  return {
    currency: 'GBP',
    deliveryCountry: 'GB',
    vatRateBps: 2000,
    coupon: null,
    lines: [],
    subtotalMinor: 100,
    discountMinor: 0,
    vatMinor: 20,
    totalMinor,
  };
}

export function order(overrides: Partial<Order> = {}): Order {
  return {
    ...quoteWithTotal(2940),
    lines: [
      {
        productId: 'prod_desk_lamp',
        productName: 'Desk Lamp',
        category: null,
        unitPriceMinor: 2450,
        quantity: 1,
        subtotalMinor: 2450,
        discountMinor: 0,
        netMinor: 2450,
        vatMinor: 490,
        totalMinor: 2940,
      },
    ],
    id: '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b',
    createdAt: '2026-12-04T10:00:00.000Z',
    status: 'open',
    paymentStatus: 'pending',
    customer: { name: 'Alice Carter' },
    expiresAt: '2026-12-04T10:10:00.000Z',
    secondsUntilExpiry: 600,
    paidAt: null,
    paymentAttempts: [],
    refund: null,
    emails: [],
    availableActions: ['pay'],
    ...overrides,
  };
}
