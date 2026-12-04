import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';

describe('POST /orders/quote', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  const quote = (body: unknown) =>
    request(app.getHttpServer())
      .post('/orders/quote')
      .send(body as object);
  const item = (productId: string, quantity = 1) => ({ productId, quantity });
  const couponOf = (customerId: string, code: string) => ({
    customerId_code: { customerId, code },
  });

  describe('pricing', () => {
    it('prices a mixed basket with a category coupon (Alice, GBP, UK VAT)', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_oak_table', 1), item('prod_usb_cable', 3)],
        couponCode: 'SOFA20',
      });

      expect(response.status).toBe(200);
      // Oak table (furniture): 34900, 20% off = 6980, net 27920, VAT 20% = 5584.
      // USB cable (electronics, no discount): 3 x 1245 = 3735, VAT 20% = 747.
      expect(response.body).toEqual({
        currency: 'GBP',
        deliveryCountry: 'GB',
        vatRateBps: 2000,
        coupon: { code: 'SOFA20', discountPercentage: 20, category: 'furniture' },
        lines: [
          {
            productId: 'prod_oak_table',
            productName: 'Oak Dining Table',
            category: 'furniture',
            unitPriceMinor: 34900,
            quantity: 1,
            subtotalMinor: 34900,
            discountMinor: 6980,
            netMinor: 27920,
            vatMinor: 5584,
            totalMinor: 33504,
          },
          {
            productId: 'prod_usb_cable',
            productName: 'USB-C Cable 2m',
            category: 'electronics',
            unitPriceMinor: 1245,
            quantity: 3,
            subtotalMinor: 3735,
            discountMinor: 0,
            netMinor: 3735,
            vatMinor: 747,
            totalMinor: 4482,
          },
        ],
        subtotalMinor: 38635,
        discountMinor: 6980,
        vatMinor: 6331,
        totalMinor: 37986,
      });
    });

    it('uses EUR prices with UK VAT for Chloe (GB delivery, EUR currency)', async () => {
      const response = await quote({
        email: 'chloe@example.test',
        items: [item('prod_desk_lamp'), item('prod_usb_cable')],
        couponCode: 'HALF5',
      });

      expect(response.status).toBe(200);
      // Desk lamp: 2900, 5.5% = 159.5 -> 160, net 2740, VAT 20% = 548.
      // USB cable: 999, 5.5% = 54.945 -> 55, net 944, VAT 20% = 188.8 -> 189.
      expect(response.body).toMatchObject({
        currency: 'EUR',
        deliveryCountry: 'GB',
        vatRateBps: 2000,
        coupon: { code: 'HALF5', discountPercentage: 5.5, category: null },
        lines: [
          {
            productId: 'prod_desk_lamp',
            unitPriceMinor: 2900,
            discountMinor: 160,
            netMinor: 2740,
            vatMinor: 548,
            totalMinor: 3288,
          },
          {
            productId: 'prod_usb_cable',
            unitPriceMinor: 999,
            discountMinor: 55,
            netMinor: 944,
            vatMinor: 189,
            totalMinor: 1133,
          },
        ],
        subtotalMinor: 3899,
        discountMinor: 215,
        vatMinor: 737,
        totalMinor: 4421,
      });
    });

    it('applies Irish VAT with no coupon (Brian)', async () => {
      const response = await quote({
        email: 'brian@example.test',
        items: [item('prod_eu_adapter')],
      });

      expect(response.status).toBe(200);
      // 1250, VAT 23% = 287.5 -> 288.
      expect(response.body).toMatchObject({
        currency: 'EUR',
        deliveryCountry: 'IE',
        vatRateBps: 2300,
        coupon: null,
        subtotalMinor: 1250,
        discountMinor: 0,
        vatMinor: 288,
        totalMinor: 1538,
      });
    });

    it('discounts every line with an all-products coupon', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_usb_cable'), item('prod_desk_lamp')],
        couponCode: 'WELCOME10',
      });

      expect(response.status).toBe(200);
      // USB cable: 1245, 10% = 124.5 -> 125, net 1120, VAT 224.
      // Desk lamp (no category): 2450, 10% = 245, net 2205, VAT 441.
      expect(response.body).toMatchObject({
        subtotalMinor: 3695,
        discountMinor: 370,
        vatMinor: 665,
        totalMinor: 3990,
      });
    });

    it('normalises the email and trims the coupon code', async () => {
      const response = await quote({
        email: '  ALICE@Example.test ',
        items: [item('prod_oak_table')],
        couponCode: ' SOFA20 ',
      });

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ currency: 'GBP', discountMinor: 6980 });
    });

    it('treats coupon codes as case-insensitive', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_oak_table')],
        couponCode: ' sofa20 ',
      });

      expect(response.status).toBe(200);
      // Oak table: 34900, 20% off = 6980.
      expect(response.body).toMatchObject({
        coupon: { code: 'SOFA20' },
        discountMinor: 6980,
      });
    });

    it('merges duplicate products by summing their quantities', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_headphones', 2), item('prod_desk_lamp', 1), item('prod_headphones', 1)],
      });

      expect(response.status).toBe(200);
      // Headphones: 3 x 8999 = 26997, VAT 20% = 5399.4 -> 5399.
      expect(response.body.lines).toHaveLength(2);
      expect(response.body.lines[0]).toMatchObject({
        productId: 'prod_headphones',
        quantity: 3,
        subtotalMinor: 26997,
        vatMinor: 5399,
        totalMinor: 32396,
      });
      expect(response.body.lines[1]).toMatchObject({ productId: 'prod_desk_lamp', quantity: 1 });
    });

    it('saves nothing', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_oak_table', 2)],
        couponCode: 'SOFA20',
      });

      expect(response.status).toBe(200);

      const table = await db.product.findUniqueOrThrow({ where: { id: 'prod_oak_table' } });
      const coupon = await db.discountCoupon.findUniqueOrThrow({
        where: couponOf('cus_alice', 'SOFA20'),
      });
      expect(table.inStock).toBe(12);
      expect(coupon.reservedByOrderId).toBeNull();
      expect(await db.order.count()).toBe(0);
      expect(await db.outboxEvent.count()).toBe(0);
    });
  });

  describe('request validation', () => {
    const valid = { email: 'alice@example.test', items: [item('prod_oak_table')] };
    const expectInvalid = async (body: unknown, field: string) => {
      const response = await quote(body);

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      expect(response.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ field })]),
      );
    };

    it('rejects a missing email', () => expectInvalid({ items: valid.items }, 'email'));

    it('rejects a malformed email', () => expectInvalid({ ...valid, email: 'nope' }, 'email'));

    it('rejects an empty basket', () => expectInvalid({ ...valid, items: [] }, 'items'));

    // Postgres refuses a NUL character in text, so one that reached a query
    // would come back as a 500. Ids and codes are plain tokens; anything else
    // is turned away here.
    it.each([
      ['a NUL character', 'prod_oak\u0000table'],
      ['a space', 'prod oak table'],
      ['a line break', 'prod_oak_table\n'],
    ])('rejects a product id with %s', (_name, productId) =>
      expectInvalid({ ...valid, items: [{ productId, quantity: 1 }] }, 'items.0.productId'),
    );

    it.each([
      ['a NUL character', 'SOFA\u000020'],
      ['a space inside', 'SOFA 20'],
    ])('rejects a coupon code with %s', (_name, couponCode) =>
      expectInvalid({ ...valid, couponCode }, 'couponCode'),
    );

    it('rejects an email with a NUL character', () =>
      expectInvalid({ ...valid, email: 'ali\u0000ce@example.test' }, 'email'));

    it('rejects a missing basket', () => expectInvalid({ email: valid.email }, 'items'));

    it('accepts 50 entries and rejects 51', async () => {
      const entries = (count: number) =>
        Array.from({ length: count }, () => item('prod_usb_cable'));

      const accepted = await quote({ ...valid, items: entries(50) });
      expect(accepted.status).toBe(200);
      expect(accepted.body.lines).toEqual([expect.objectContaining({ quantity: 50 })]);

      await expectInvalid({ ...valid, items: entries(51) }, 'items');
    });

    it('rejects quantity 0', () =>
      expectInvalid({ ...valid, items: [item('prod_oak_table', 0)] }, 'items.0.quantity'));

    it('rejects quantity 1000', () =>
      expectInvalid({ ...valid, items: [item('prod_oak_table', 1000)] }, 'items.0.quantity'));

    it('accepts quantity 999 on a backorder product', async () => {
      const response = await quote({ ...valid, items: [item('prod_backorder_bookshelf', 999)] });

      expect(response.status).toBe(200);
    });

    it('accepts duplicates that merge to exactly 999', async () => {
      const response = await quote({
        ...valid,
        items: [item('prod_backorder_bookshelf', 500), item('prod_backorder_bookshelf', 499)],
      });

      expect(response.status).toBe(200);
      expect(response.body.lines).toEqual([expect.objectContaining({ quantity: 999 })]);
    });

    it('rejects two entries of 500 of one product', async () => {
      const response = await quote({
        ...valid,
        items: [item('prod_backorder_bookshelf', 500), item('prod_backorder_bookshelf', 500)],
      });

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });

    it('rejects an order whose amount does not fit the money columns', async () => {
      // 999 x 3,000,000 = 2,997,000,000 > 2,147,483,647 (int4).
      await db.product.update({
        where: { id: 'prod_backorder_bookshelf' },
        data: { gbpMinor: 3_000_000 },
      });

      const response = await quote({ ...valid, items: [item('prod_backorder_bookshelf', 999)] });

      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({
        code: 'VALIDATION_FAILED',
        message: expect.stringMatching(/too large/i),
      });
    });

    it('accepts the largest amount that still fits', async () => {
      // 1 x 1,789,569,705 + 20% VAT (357,913,941) = 2,147,483,646.
      await db.product.update({
        where: { id: 'prod_backorder_bookshelf' },
        data: { gbpMinor: 1_789_569_705 },
      });

      const response = await quote({ ...valid, items: [item('prod_backorder_bookshelf', 1)] });

      expect(response.status).toBe(200);
      expect(response.body.totalMinor).toBe(2_147_483_646);
    });

    it('rejects duplicates that merge to more than 999 and names the product', async () => {
      const response = await quote({
        ...valid,
        items: [
          item('prod_oak_table', 1),
          item('prod_backorder_bookshelf', 500),
          item('prod_backorder_bookshelf', 500),
        ],
      });

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
      expect(response.body.error.details).toEqual([
        {
          field: 'items',
          messages: [expect.stringContaining('999')],
          productId: 'prod_backorder_bookshelf',
        },
      ]);
    });

    it('rejects a fractional quantity', () =>
      expectInvalid({ ...valid, items: [item('prod_oak_table', 1.5)] }, 'items.0.quantity'));

    it('rejects an item without a product id', () =>
      expectInvalid({ ...valid, items: [{ quantity: 1 }] }, 'items.0.productId'));

    it('rejects unknown properties', () =>
      expectInvalid({ ...valid, totalMinor: 1 }, 'totalMinor'));
  });

  describe('customer and products', () => {
    it('answers 404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
      const response = await quote({
        email: 'nobody@example.test',
        items: [item('prod_oak_table')],
      });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    });

    it('answers 404 PRODUCT_NOT_FOUND with the product id', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_oak_table'), item('prod_missing')],
      });

      expect(response.status).toBe(404);
      expect(response.body.error).toMatchObject({
        code: 'PRODUCT_NOT_FOUND',
        details: { productId: 'prod_missing' },
      });
    });

    it('answers 422 when a product has no price in the customer currency', async () => {
      const response = await quote({
        email: 'brian@example.test',
        items: [item('prod_uk_kettle')],
      });

      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({
        code: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
        details: { productId: 'prod_uk_kettle', currency: 'EUR' },
      });
    });
  });

  describe('coupons', () => {
    it("answers 404 COUPON_NOT_FOUND for another customer's coupon", async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_headphones')],
        couponCode: 'TECH15',
      });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('COUPON_NOT_FOUND');
    });

    it('answers 404 COUPON_NOT_FOUND for a code that does not exist', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_headphones')],
        couponCode: 'NOPE',
      });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('COUPON_NOT_FOUND');
    });

    it('answers 422 COUPON_EXPIRED for an expired coupon', async () => {
      const response = await quote({
        email: 'brian@example.test',
        items: [item('prod_headphones')],
        couponCode: 'OLD50',
      });

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('COUPON_EXPIRED');
    });

    it('answers 409 COUPON_ALREADY_USED for a used coupon', async () => {
      await db.discountCoupon.update({
        where: couponOf('cus_alice', 'WELCOME10'),
        data: { usedAt: new Date() },
      });

      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_headphones')],
        couponCode: 'WELCOME10',
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('COUPON_ALREADY_USED');
    });

    it('answers 409 COUPON_ALREADY_USED for a coupon held by an unpaid order', async () => {
      await db.discountCoupon.update({
        where: couponOf('cus_alice', 'WELCOME10'),
        data: { reservedByOrderId: 'some-order' },
      });

      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_headphones')],
        couponCode: 'WELCOME10',
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('COUPON_ALREADY_USED');
    });

    it('answers 422 COUPON_NOT_ELIGIBLE when no line is in the coupon category', async () => {
      const response = await quote({
        email: 'alice@example.test',
        // Electronics and a product with no category; SOFA20 is furniture only.
        items: [item('prod_headphones'), item('prod_desk_lamp')],
        couponCode: 'SOFA20',
      });

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('COUPON_NOT_ELIGIBLE');
    });
  });

  describe('stock (advisory)', () => {
    it('answers 409 OUT_OF_STOCK when the quantity is above stock', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_oak_table'), item('prod_last_armchair', 2)],
      });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: 'OUT_OF_STOCK',
        details: { items: [{ productId: 'prod_last_armchair', requested: 2, available: 1 }] },
      });
    });

    it('reports every short line, in request order', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [
          item('prod_soldout_monitor', 3),
          item('prod_oak_table'),
          item('prod_last_armchair', 2),
        ],
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('OUT_OF_STOCK');
      expect(response.body.error.details).toEqual({
        items: [
          { productId: 'prod_soldout_monitor', requested: 3, available: 0 },
          { productId: 'prod_last_armchair', requested: 2, available: 1 },
        ],
      });
    });

    it('counts merged duplicates against stock', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_last_armchair'), item('prod_last_armchair')],
      });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: 'OUT_OF_STOCK',
        details: { items: [{ productId: 'prod_last_armchair', requested: 2, available: 1 }] },
      });
    });

    it('accepts the last unit', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_last_armchair')],
      });

      expect(response.status).toBe(200);
    });

    it('answers 409 OUT_OF_STOCK for a sold-out product without backorder', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_soldout_monitor')],
      });

      expect(response.status).toBe(409);
      expect(response.body.error.details).toEqual({
        items: [{ productId: 'prod_soldout_monitor', requested: 1, available: 0 }],
      });
    });

    it('accepts a sold-out product that allows backorder', async () => {
      const response = await quote({
        email: 'alice@example.test',
        items: [item('prod_backorder_bookshelf', 3)],
      });

      expect(response.status).toBe(200);
      // 3 x 12950 = 38850, VAT 20% = 7770.
      expect(response.body).toMatchObject({ subtotalMinor: 38850, totalMinor: 46620 });
    });
  });
});
