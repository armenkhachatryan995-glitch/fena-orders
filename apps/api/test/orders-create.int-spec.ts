import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { restoreAppClock, shiftAppClock } from './helpers/clock';
import { closeDb, db, dbNow as dbClock, resetDb } from './helpers/db';
import { TEST_ENV } from './helpers/test-env';

describe('POST /orders', () => {
  let app: INestApplication;
  let keyCounter = 0;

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

  const newKey = () => `order-create-key-${++keyCounter}`;
  const create = (body: unknown, key: string | null = newKey()) => {
    const call = request(app.getHttpServer()).post('/orders');
    if (key !== null) void call.set('Idempotency-Key', key);
    return call.send(body as object);
  };
  const item = (productId: string, quantity = 1) => ({ productId, quantity });
  /** The database clock in milliseconds: the clock that decides payment and expiry. */
  const dbNow = async () => (await dbClock()).getTime();
  const stockOf = async (id: string) =>
    (await db.product.findUniqueOrThrow({ where: { id } })).inStock;
  const coupon = (customerId: string, code: string) =>
    db.discountCoupon.findUniqueOrThrow({ where: { customerId_code: { customerId, code } } });

  const aliceBasket = {
    email: 'alice@example.test',
    items: [item('prod_oak_table', 1), item('prod_usb_cable', 3)],
    couponCode: 'SOFA20',
  };

  describe('a new order', () => {
    it('is created open and pending, priced like the quote', async () => {
      const before = await dbNow();
      const response = await create(aliceBasket);
      const after = await dbNow();

      expect(response.status).toBe(201);
      // Oak table (furniture): 34900, 20% off = 6980, net 27920, VAT 20% = 5584.
      // USB cable (electronics, no discount): 3 x 1245 = 3735, VAT 20% = 747.
      expect(response.body).toMatchObject({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        status: 'open',
        paymentStatus: 'pending',
        customer: { name: 'Alice Carter' },
        currency: 'GBP',
        deliveryCountry: 'GB',
        vatRateBps: 2000,
        coupon: { code: 'SOFA20', discountPercentage: 20, category: 'furniture' },
        subtotalMinor: 38635,
        discountMinor: 6980,
        vatMinor: 6331,
        totalMinor: 37986,
        paidAt: null,
        paymentAttempts: [],
        refund: null,
        emails: [],
        availableActions: ['pay'],
      });
      expect(response.body.lines).toEqual([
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
      ]);

      const expirySeconds = Number(TEST_ENV.ORDER_EXPIRY_SECONDS);
      const expiresAt = new Date(response.body.expiresAt as string).getTime();
      // 1 ms of slack: the database clock counts microseconds, and `before`
      // and the deadline are each cut to milliseconds on their own way here.
      expect(expiresAt).toBeGreaterThanOrEqual(before + expirySeconds * 1000 - 1);
      expect(expiresAt).toBeLessThanOrEqual(after + expirySeconds * 1000);
      expect(response.body.secondsUntilExpiry).toBeGreaterThanOrEqual(expirySeconds - 2);
      expect(response.body.secondsUntilExpiry).toBeLessThanOrEqual(expirySeconds);
    });

    it('takes expiresAt from the database clock, not from the clock of the API instance', async () => {
      const before = await dbNow();
      // This instance believes it is a day earlier than the database does.
      shiftAppClock(-86_400_000);
      const response = await (async () => {
        try {
          return await create(aliceBasket);
        } finally {
          restoreAppClock();
        }
      })();
      const after = await dbNow();

      expect(response.status).toBe(201);
      const expirySeconds = Number(TEST_ENV.ORDER_EXPIRY_SECONDS);
      const expiresAt = new Date(response.body.expiresAt as string).getTime();
      expect(expiresAt).toBeGreaterThanOrEqual(before + expirySeconds * 1000 - 1);
      expect(expiresAt).toBeLessThanOrEqual(after + expirySeconds * 1000);
      const [event] = await db.outboxEvent.findMany();
      expect(event!.payload).toMatchObject({ expiresAt: response.body.expiresAt });
    });

    it("does not return the customer's email, which identifies the customer", async () => {
      const key = newKey();
      const response = await create(aliceBasket, key);
      const replay = await create(aliceBasket, key);

      expect(response.body.customer).toEqual({ name: 'Alice Carter' });
      expect(JSON.stringify(response.body)).not.toContain('alice@example.test');
      expect(replay.status).toBe(200);
      expect(JSON.stringify(replay.body)).not.toContain('alice@example.test');
    });

    it('has the same lines and totals as the quote for the same input', async () => {
      const basket = {
        email: 'chloe@example.test',
        items: [item('prod_usb_cable', 2), item('prod_desk_lamp'), item('prod_usb_cable', 1)],
        couponCode: 'half5',
      };
      const quote = await request(app.getHttpServer()).post('/orders/quote').send(basket);
      expect(quote.status).toBe(200);

      const response = await create(basket);

      expect(response.status).toBe(201);
      for (const field of [
        'currency',
        'deliveryCountry',
        'vatRateBps',
        'coupon',
        'lines',
        'subtotalMinor',
        'discountMinor',
        'vatMinor',
        'totalMinor',
      ]) {
        expect(response.body[field]).toEqual(quote.body[field]);
      }
      expect(response.body.lines.map((line: { productId: string }) => line.productId)).toEqual([
        'prod_usb_cable',
        'prod_desk_lamp',
      ]);
    });

    it('stores a snapshot of prices, VAT rate and coupon', async () => {
      const response = await create(aliceBasket);

      const order = await db.order.findUniqueOrThrow({
        where: { id: response.body.id as string },
        include: { lines: { orderBy: { position: 'asc' } } },
      });
      expect(order).toMatchObject({
        customerId: 'cus_alice',
        currency: 'GBP',
        deliveryCountry: 'GB',
        vatRateBps: 2000,
        couponCode: 'SOFA20',
        couponCategory: 'furniture',
        subtotalMinor: 38635,
        discountMinor: 6980,
        vatMinor: 6331,
        totalMinor: 37986,
        status: 'open',
        paymentStatus: 'pending',
      });
      expect(order.couponPercentage?.toString()).toBe('20');
      expect(
        order.lines.map((line) => [line.productId, line.unitPriceMinor, line.totalMinor]),
      ).toEqual([
        ['prod_oak_table', 34900, 33504],
        ['prod_usb_cable', 1245, 4482],
      ]);
    });

    it('decreases stock by the ordered quantity', async () => {
      const response = await create(aliceBasket);

      expect(response.status).toBe(201);
      expect(await stockOf('prod_oak_table')).toBe(11); // 12 - 1
      expect(await stockOf('prod_usb_cable')).toBe(97); // 100 - 3
      expect(await stockOf('prod_headphones')).toBe(30); // not ordered
    });

    it('reserves the coupon for the order', async () => {
      const response = await create(aliceBasket);

      const sofa20 = await coupon('cus_alice', 'SOFA20');
      expect(sofa20.reservedByOrderId).toBe(response.body.id);
      expect(sofa20.usedAt).toBeNull();
      expect((await coupon('cus_alice', 'WELCOME10')).reservedByOrderId).toBeNull();
    });

    it('writes one order.created outbox event with the order id and expiry', async () => {
      const response = await create(aliceBasket);

      const events = await db.outboxEvent.findMany();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'order.created',
        payload: { orderId: response.body.id, expiresAt: response.body.expiresAt },
        publishedAt: null,
      });
    });

    it('accepts an order without a coupon', async () => {
      const response = await create({
        email: 'brian@example.test',
        items: [item('prod_eu_adapter')],
      });

      expect(response.status).toBe(201);
      // 1250, VAT 23% = 287.5 -> 288.
      expect(response.body).toMatchObject({
        coupon: null,
        currency: 'EUR',
        vatRateBps: 2300,
        subtotalMinor: 1250,
        discountMinor: 0,
        vatMinor: 288,
        totalMinor: 1538,
      });
    });
  });

  describe('Idempotency-Key', () => {
    it('answers 400 IDEMPOTENCY_KEY_REQUIRED without the header', async () => {
      const response = await create(aliceBasket, null);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(await db.order.count()).toBe(0);
    });

    it.each(['short', 'fifteen-chars-x', 'sixteen chars !!'])(
      'answers 422 VALIDATION_FAILED for the malformed or too short key %p',
      async (key) => {
        const response = await create(aliceBasket, key);

        expect(response.status).toBe(422);
        expect(response.body.error).toMatchObject({
          code: 'VALIDATION_FAILED',
          details: [expect.objectContaining({ field: 'Idempotency-Key' })],
        });
        expect(await db.order.count()).toBe(0);
      },
    );

    it('accepts a key of 16 characters', async () => {
      const response = await create(aliceBasket, 'sixteen-chars-xx');

      expect(response.status).toBe(201);
    });

    it('does not remember a failed request: the same key works once stock is back', async () => {
      const key = newKey();
      const basket = { email: 'alice@example.test', items: [item('prod_last_armchair', 2)] };
      const refused = await create(basket, key);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('OUT_OF_STOCK');
      await db.product.update({ where: { id: 'prod_last_armchair' }, data: { inStock: 5 } });

      const retried = await create(basket, key);

      expect(retried.status).toBe(201);
      expect(await db.order.count()).toBe(1);
      expect(await stockOf('prod_last_armchair')).toBe(3);
    });

    it('returns the same order with 200 when the request is repeated', async () => {
      const key = newKey();
      const first = await create(aliceBasket, key);
      const second = await create(aliceBasket, key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.id).toBe(first.body.id);
      expect(second.body).toMatchObject({ totalMinor: 37986, expiresAt: first.body.expiresAt });
      expect(await db.order.count()).toBe(1);
      expect(await stockOf('prod_oak_table')).toBe(11);
      expect(await stockOf('prod_usb_cable')).toBe(97);
      expect(await db.outboxEvent.count()).toBe(1);
    });

    it('treats a differently written but equal body as the same request', async () => {
      const key = newKey();
      const first = await create(aliceBasket, key);
      const second = await create(
        {
          email: 'ALICE@example.test',
          items: [item('prod_usb_cable', 2), item('prod_oak_table'), item('prod_usb_cable')],
          couponCode: 'sofa20',
        },
        key,
      );

      expect(second.status).toBe(200);
      expect(second.body.id).toBe(first.body.id);
    });

    it('replays even when the same request could no longer be placed', async () => {
      const key = newKey();
      const basket = { email: 'alice@example.test', items: [item('prod_last_armchair')] };
      const first = await create(basket, key);
      expect(await stockOf('prod_last_armchair')).toBe(0);

      const second = await create(basket, key);

      expect(second.status).toBe(200);
      expect(second.body.id).toBe(first.body.id);
      expect(await stockOf('prod_last_armchair')).toBe(0);
    });

    it('answers 409 IDEMPOTENCY_KEY_REUSED for the same key with a different body', async () => {
      const key = newKey();
      await create(aliceBasket, key);

      const response = await create(
        { ...aliceBasket, items: [item('prod_oak_table', 2), item('prod_usb_cable', 3)] },
        key,
      );

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await db.order.count()).toBe(1);
      expect(await stockOf('prod_oak_table')).toBe(11);
    });

    it("answers 409 IDEMPOTENCY_KEY_REUSED for another customer's request with the same key", async () => {
      const key = newKey();
      await create({ email: 'alice@example.test', items: [item('prod_headphones')] }, key);

      const response = await create(
        { email: 'emma@example.test', items: [item('prod_headphones')] },
        key,
      );

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      // The other customer's order is not disclosed.
      expect(response.body.error.details).toBeUndefined();
    });
  });

  describe('expectedTotalMinor: the total the customer saw', () => {
    const quotedTotal = async () => {
      const quote = await request(app.getHttpServer()).post('/orders/quote').send(aliceBasket);
      expect(quote.status).toBe(200);
      return quote.body.totalMinor as number;
    };

    it('creates the order when it matches the server total', async () => {
      const response = await create({ ...aliceBasket, expectedTotalMinor: await quotedTotal() });

      expect(response.status).toBe(201);
    });

    it('answers 409 PRICE_CHANGED with the new total and takes nothing when it differs', async () => {
      const total = await quotedTotal();
      const stockBefore = await stockOf('prod_oak_table');

      const response = await create({ ...aliceBasket, expectedTotalMinor: total - 100 });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: 'PRICE_CHANGED',
        details: { expectedTotalMinor: total - 100, totalMinor: total },
      });
      expect(await db.order.count()).toBe(0);
      expect(await db.outboxEvent.count()).toBe(0);
      expect(await stockOf('prod_oak_table')).toBe(stockBefore);
      expect((await coupon('cus_alice', 'SOFA20')).reservedByOrderId).toBeNull();
    });

    it('is part of the request: the same key with another expected total is a different request', async () => {
      const total = await quotedTotal();
      const key = newKey();
      expect((await create({ ...aliceBasket, expectedTotalMinor: total }, key)).status).toBe(201);

      expect((await create({ ...aliceBasket, expectedTotalMinor: total }, key)).status).toBe(200);
      const other = await create({ ...aliceBasket, expectedTotalMinor: total + 1 }, key);
      expect(other.status).toBe(409);
      expect(other.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it.each([-1, 1.5, '100'])(
      'is refused when it is not a whole number of minor units (%p)',
      async (value) => {
        const response = await create({ ...aliceBasket, expectedTotalMinor: value });

        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe('VALIDATION_FAILED');
      },
    );

    it('is not accepted by the quote, which has no total to compare with', async () => {
      const response = await request(app.getHttpServer())
        .post('/orders/quote')
        .send({ ...aliceBasket, expectedTotalMinor: 1 });

      expect(response.status).toBe(422);
    });
  });

  describe('stock', () => {
    it('answers 409 OUT_OF_STOCK and persists nothing', async () => {
      const response = await create({
        email: 'alice@example.test',
        items: [item('prod_last_armchair', 2)],
        couponCode: 'SOFA20',
      });

      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({
        code: 'OUT_OF_STOCK',
        details: { items: [{ productId: 'prod_last_armchair', requested: 2, available: 1 }] },
      });
      expect(await db.order.count()).toBe(0);
      expect(await db.orderLine.count()).toBe(0);
      expect(await db.outboxEvent.count()).toBe(0);
      expect(await stockOf('prod_last_armchair')).toBe(1);
      expect((await coupon('cus_alice', 'SOFA20')).reservedByOrderId).toBeNull();
    });

    it('sells the last unit, then refuses the next order', async () => {
      const basket = { email: 'alice@example.test', items: [item('prod_last_armchair')] };

      expect((await create(basket)).status).toBe(201);
      const second = await create({ ...basket, email: 'emma@example.test' });

      expect(second.status).toBe(409);
      expect(second.body.error.code).toBe('OUT_OF_STOCK');
      expect(await stockOf('prod_last_armchair')).toBe(0);
    });

    it('accepts a backorder product with no stock; stock goes negative', async () => {
      const response = await create({
        email: 'alice@example.test',
        items: [item('prod_backorder_bookshelf', 3)],
      });

      expect(response.status).toBe(201);
      // 3 x 12950 = 38850, VAT 20% = 7770.
      expect(response.body).toMatchObject({ subtotalMinor: 38850, totalMinor: 46620 });
      expect(await stockOf('prod_backorder_bookshelf')).toBe(-3);
    });

    it('returns the stock taken for an earlier line when a later line fails', async () => {
      // Stock is taken in product id order: headphones first, then the sold-out monitor.
      const response = await create({
        email: 'alice@example.test',
        items: [item('prod_soldout_monitor'), item('prod_headphones', 2)],
      });

      expect(response.status).toBe(409);
      expect(response.body.error.details).toEqual({
        items: [{ productId: 'prod_soldout_monitor', requested: 1, available: 0 }],
      });
      expect(await stockOf('prod_headphones')).toBe(30);
      expect(await db.order.count()).toBe(0);
    });
  });

  describe('coupon', () => {
    it('answers 409 COUPON_ALREADY_USED when another open order holds the coupon', async () => {
      await create(aliceBasket);

      const response = await create({
        email: 'alice@example.test',
        items: [item('prod_velvet_sofa')],
        couponCode: 'SOFA20',
      });

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('COUPON_ALREADY_USED');
      expect(await db.order.count()).toBe(1);
      expect(await stockOf('prod_velvet_sofa')).toBe(5);
    });
  });

  describe('rejected requests persist nothing', () => {
    it.each([
      ['an invalid body', { email: 'alice@example.test', items: [] }, 422, 'VALIDATION_FAILED'],
      [
        'a NUL character in a product id',
        { email: 'alice@example.test', items: [item('prod_oak\u0000table')] },
        422,
        'VALIDATION_FAILED',
      ],
      [
        'a NUL character in the coupon code',
        {
          email: 'alice@example.test',
          items: [item('prod_oak_table')],
          couponCode: 'SOFA\u000020',
        },
        422,
        'VALIDATION_FAILED',
      ],
      [
        'an unknown customer',
        { email: 'nobody@example.test', items: [item('prod_oak_table')] },
        404,
        'CUSTOMER_NOT_FOUND',
      ],
      [
        'a product not sold in the customer currency',
        { email: 'brian@example.test', items: [item('prod_headphones'), item('prod_uk_kettle')] },
        422,
        'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
      ],
      [
        'an expired coupon',
        { email: 'brian@example.test', items: [item('prod_headphones')], couponCode: 'OLD50' },
        422,
        'COUPON_EXPIRED',
      ],
    ])('%s', async (_name, body, status, code) => {
      const response = await create(body);

      expect(response.status).toBe(status);
      expect(response.body.error.code).toBe(code);
      expect(await db.order.count()).toBe(0);
      expect(await db.outboxEvent.count()).toBe(0);
      expect(await stockOf('prod_headphones')).toBe(30);
    });
  });
});
