import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Seed data. The brief says customers and products "are provided as initial
 * data" but no file came with it, so this set is our own and is built to cover
 * every rule in the design: both countries and currencies (including the
 * mismatched pairs), each coupon kind, missing prices, stock edge cases and
 * amounts that land exactly on a rounding half.
 *
 * Idempotent: rows are created when missing and never overwritten, so running
 * the seed again does not reset stock, counters or coupon state.
 */

type CustomerSeed = Prisma.CustomerCreateInput;
type ProductSeed = Prisma.ProductCreateInput;
type CouponSeed = Omit<Prisma.DiscountCouponUncheckedCreateInput, 'id'>;

export const SEED_CUSTOMERS: CustomerSeed[] = [
  {
    id: 'cus_alice',
    name: 'Alice Carter',
    email: 'alice@example.test',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
  },
  {
    id: 'cus_brian',
    name: "Brian O'Connor",
    email: 'brian@example.test',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
  },
  // Country and currency do not match: UK VAT, prices in EUR.
  {
    id: 'cus_chloe',
    name: 'Chloe Martin',
    email: 'chloe@example.test',
    deliveryCountry: 'GB',
    orderCurrency: 'EUR',
  },
  // The opposite mismatch: Irish VAT, prices in GBP.
  {
    id: 'cus_dmitri',
    name: 'Dmitri Volkov',
    email: 'dmitri@example.test',
    deliveryCountry: 'IE',
    orderCurrency: 'GBP',
  },
  {
    id: 'cus_emma',
    name: 'Emma Hughes',
    email: 'emma@example.test',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
  },
];

export const SEED_COUPONS: CouponSeed[] = [
  { customerId: 'cus_alice', code: 'WELCOME10', discountPercentage: '10.00', category: null },
  { customerId: 'cus_alice', code: 'SOFA20', discountPercentage: '20.00', category: 'furniture' },
  { customerId: 'cus_brian', code: 'TECH15', discountPercentage: '15.00', category: 'electronics' },
  {
    customerId: 'cus_brian',
    code: 'OLD50',
    discountPercentage: '50.00',
    category: null,
    expired: true,
  },
  // Decimal percentage.
  { customerId: 'cus_chloe', code: 'HALF5', discountPercentage: '5.50', category: null },
];

export const SEED_PRODUCTS: ProductSeed[] = [
  {
    id: 'prod_oak_table',
    name: 'Oak Dining Table',
    shortDescription: 'Solid oak table that seats six.',
    category: 'furniture',
    inStock: 12,
    gbpMinor: 34900,
    eurMinor: 39900,
  },
  {
    id: 'prod_velvet_sofa',
    name: 'Velvet Sofa',
    shortDescription: 'Three-seat sofa in dark green velvet.',
    category: 'furniture',
    inStock: 5,
    gbpMinor: 79900,
    eurMinor: 89900,
  },
  {
    id: 'prod_headphones',
    name: 'Wireless Headphones',
    shortDescription: 'Over-ear, noise cancelling, 30 hours of battery.',
    category: 'electronics',
    inStock: 30,
    gbpMinor: 8999,
    eurMinor: 9999,
  },
  // Rounding cases: 10% of 1245 = 124.5 (exact half); 15% of 999 = 149.85.
  {
    id: 'prod_usb_cable',
    name: 'USB-C Cable 2m',
    shortDescription: 'Braided fast-charging cable.',
    category: 'electronics',
    inStock: 100,
    gbpMinor: 1245,
    eurMinor: 999,
  },
  // No category: only an "all products" coupon discounts it.
  // Rounding case: 5.5% of 2900 = 159.5 (exact half).
  {
    id: 'prod_desk_lamp',
    name: 'Desk Lamp',
    shortDescription: 'Adjustable LED lamp with a warm light.',
    category: null,
    inStock: 40,
    gbpMinor: 2450,
    eurMinor: 2900,
  },
  // GBP only: cannot be ordered by customers who pay in EUR.
  {
    id: 'prod_uk_kettle',
    name: 'Electric Kettle (UK plug)',
    shortDescription: '1.7 litre kettle, sold in pounds only.',
    category: 'electronics',
    inStock: 15,
    gbpMinor: 3499,
    eurMinor: null,
  },
  // EUR only. Rounding case: 23% VAT on 1250 = 287.5 (exact half).
  {
    id: 'prod_eu_adapter',
    name: 'Travel Adapter (EU)',
    shortDescription: 'Compact adapter, sold in euros only.',
    category: 'electronics',
    inStock: 25,
    gbpMinor: null,
    eurMinor: 1250,
  },
  // One left: two simultaneous orders, exactly one succeeds.
  {
    id: 'prod_last_armchair',
    name: 'Reading Armchair (last one)',
    shortDescription: 'Display model, a single unit left.',
    category: 'furniture',
    inStock: 1,
    gbpMinor: 25900,
    eurMinor: 29900,
  },
  // Out of stock, backorder off: cannot be ordered.
  {
    id: 'prod_soldout_monitor',
    name: '27" Monitor (sold out)',
    shortDescription: 'Out of stock and not available for backorder.',
    category: 'electronics',
    inStock: 0,
    allowSellingWhenOutOfStock: false,
    gbpMinor: 21900,
    eurMinor: 24900,
  },
  // Out of stock, backorder on: can be ordered, stock goes negative.
  {
    id: 'prod_backorder_bookshelf',
    name: 'Walnut Bookshelf (backorder)',
    shortDescription: 'Out of stock, ships when new stock arrives.',
    category: 'furniture',
    inStock: 0,
    allowSellingWhenOutOfStock: true,
    gbpMinor: 12950,
    eurMinor: 14950,
  },
];

export async function seed(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction([
    ...SEED_CUSTOMERS.map((customer) =>
      prisma.customer.upsert({ where: { id: customer.id }, create: customer, update: {} }),
    ),
    ...SEED_PRODUCTS.map((product) =>
      prisma.product.upsert({ where: { id: product.id }, create: product, update: {} }),
    ),
    ...SEED_COUPONS.map((coupon) =>
      prisma.discountCoupon.upsert({
        where: { customerId_code: { customerId: coupon.customerId, code: coupon.code } },
        create: coupon,
        update: {},
      }),
    ),
  ]);
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    await seed(prisma);
    const [customers, products, coupons] = await Promise.all([
      prisma.customer.count(),
      prisma.product.count(),
      prisma.discountCoupon.count(),
    ]);
    console.warn(`Seeded: ${customers} customers, ${products} products, ${coupons} coupons.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
