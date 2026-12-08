import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';

interface ProductBody {
  id: string;
  [key: string]: unknown;
}

describe('catalog', () => {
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

  const lookup = (email: string) =>
    request(app.getHttpServer()).get('/customers/lookup').query({ email });
  const products = (email: string) =>
    request(app.getHttpServer()).get('/products').query({ email });

  describe('GET /customers/lookup', () => {
    it('returns country, currency, VAT rate and coupons of a known customer', async () => {
      const response = await lookup('alice@example.test');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        name: 'Alice Carter',
        email: 'alice@example.test',
        deliveryCountry: 'GB',
        orderCurrency: 'GBP',
        vatRateBps: 2000,
        coupons: [
          {
            code: 'SOFA20',
            discountPercentage: 20,
            category: 'furniture',
            usable: true,
            reason: null,
          },
          {
            code: 'WELCOME10',
            discountPercentage: 10,
            category: null,
            usable: true,
            reason: null,
          },
        ],
      });
    });

    it('uses the Irish VAT rate for a customer who delivers to Ireland', async () => {
      const response = await lookup('dmitri@example.test');

      expect(response.body).toMatchObject({
        deliveryCountry: 'IE',
        orderCurrency: 'GBP',
        vatRateBps: 2300,
        coupons: [],
      });
    });

    it('ignores letter case and surrounding spaces in the email', async () => {
      const response = await lookup('  Alice@Example.TEST ');

      expect(response.status).toBe(200);
      expect(response.body.email).toBe('alice@example.test');
    });

    it('marks an expired coupon as not usable', async () => {
      const response = await lookup('brian@example.test');

      expect(response.body.coupons).toEqual([
        { code: 'OLD50', discountPercentage: 50, category: null, usable: false, reason: 'expired' },
        {
          code: 'TECH15',
          discountPercentage: 15,
          category: 'electronics',
          usable: true,
          reason: null,
        },
      ]);
    });

    it('returns a decimal percentage as a number', async () => {
      const response = await lookup('chloe@example.test');

      expect(response.body.coupons).toEqual([
        { code: 'HALF5', discountPercentage: 5.5, category: null, usable: true, reason: null },
      ]);
    });

    it('marks used and reserved coupons as not usable', async () => {
      const where = (code: string) => ({ customerId_code: { customerId: 'cus_alice', code } });
      await db.discountCoupon.update({ where: where('SOFA20'), data: { usedAt: new Date() } });
      await db.discountCoupon.update({
        where: where('WELCOME10'),
        data: { reservedByOrderId: 'some-order' },
      });

      const response = await lookup('alice@example.test');

      expect(response.body.coupons).toEqual([
        expect.objectContaining({ code: 'SOFA20', usable: false, reason: 'used' }),
        expect.objectContaining({ code: 'WELCOME10', usable: false, reason: 'reserved' }),
      ]);
    });

    it('answers 404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
      const response = await lookup('nobody@example.test');

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    });

    it('answers 422 for a malformed email', async () => {
      const response = await lookup('not-an-email');

      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: [{ field: 'email', messages: [expect.any(String)] }],
      });
    });

    it('answers 422 when the email is missing', async () => {
      const response = await request(app.getHttpServer()).get('/customers/lookup');

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('GET /products', () => {
    const byId = (body: { products: ProductBody[] }, id: string) =>
      body.products.find((product) => product.id === id);

    it('lists every product with the price in the customer currency', async () => {
      const response = await products('brian@example.test');

      expect(response.status).toBe(200);
      expect(response.body.currency).toBe('EUR');
      expect(response.body.products).toHaveLength(10);
      expect(byId(response.body, 'prod_headphones')).toEqual({
        id: 'prod_headphones',
        name: 'Wireless Headphones',
        shortDescription: 'Over-ear, noise cancelling, 30 hours of battery.',
        category: 'electronics',
        priceMinor: 9999,
        inStock: 30,
        backorder: false,
        backorderAllowed: false,
        orderable: true,
        reason: null,
      });
    });

    it('uses GBP prices for a customer who pays in pounds', async () => {
      const response = await products('alice@example.test');

      expect(response.body.currency).toBe('GBP');
      expect(byId(response.body, 'prod_headphones')).toMatchObject({ priceMinor: 8999 });
      expect(byId(response.body, 'prod_eu_adapter')).toMatchObject({
        priceMinor: null,
        orderable: false,
        reason: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
      });
    });

    it('flags a product with no price in the customer currency', async () => {
      const response = await products('brian@example.test');

      expect(byId(response.body, 'prod_uk_kettle')).toMatchObject({
        priceMinor: null,
        orderable: false,
        reason: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
      });
    });

    it('flags a sold-out product that cannot be backordered', async () => {
      const response = await products('brian@example.test');

      expect(byId(response.body, 'prod_soldout_monitor')).toMatchObject({
        priceMinor: 24900,
        inStock: 0,
        backorder: false,
        orderable: false,
        reason: 'OUT_OF_STOCK',
      });
    });

    it('keeps a sold-out product orderable when backorder is allowed', async () => {
      const response = await products('brian@example.test');

      expect(byId(response.body, 'prod_backorder_bookshelf')).toMatchObject({
        priceMinor: 14950,
        inStock: 0,
        backorder: true,
        orderable: true,
        reason: null,
      });
    });

    it('says that a product can be backordered also while it still has stock', async () => {
      // `backorder` only says "sold out but still sold". A client that limits
      // the quantity needs the rule itself: with stock 3 it must not stop at 3.
      await db.product.update({
        where: { id: 'prod_backorder_bookshelf' },
        data: { inStock: 3 },
      });

      const response = await products('brian@example.test');

      expect(byId(response.body, 'prod_backorder_bookshelf')).toMatchObject({
        inStock: 3,
        backorder: false,
        backorderAllowed: true,
        orderable: true,
      });
      expect(byId(response.body, 'prod_soldout_monitor')).toMatchObject({
        backorderAllowed: false,
      });
    });

    it('answers 404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
      const response = await products('nobody@example.test');

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    });

    it('answers 422 for a malformed email', async () => {
      const response = await products('nope');

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe('VALIDATION_FAILED');
    });
  });
});
