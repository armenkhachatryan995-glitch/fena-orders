import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';
import { releaseTogether } from './helpers/locks';

/**
 * Real parallel HTTP requests against a listening server, with no sleeps and
 * no hooks into the service. Every assertion holds for any interleaving, so a
 * correct implementation always passes.
 *
 * Firing requests together does not by itself prove that they overlapped: a
 * broken guard could pass by luck. The tests under "proven overlap" therefore
 * hold the contended row locked until every request is waiting on it (see
 * `releaseTogether`), which makes the race certain rather than likely.
 */
describe('POST /orders under concurrency', () => {
  let app: INestApplication;
  let baseUrl: string;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  const EMAILS = ['alice', 'brian', 'chloe', 'dmitri', 'emma'].map((n) => `${n}@example.test`);
  const newKey = () => `order-race-key-${++keyCounter}`;
  const create = (body: object, key = newKey()) =>
    request(baseUrl).post('/orders').set('Idempotency-Key', key).send(body);
  const item = (productId: string, quantity = 1) => ({ productId, quantity });
  const stockOf = async (id: string) =>
    (await db.product.findUniqueOrThrow({ where: { id } })).inStock;
  const statuses = (responses: { status: number }[]) =>
    responses.map((response) => response.status).sort();

  it('sells the last unit exactly once to 10 simultaneous orders', async () => {
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        create({ email: EMAILS[i % EMAILS.length], items: [item('prod_last_armchair')] }),
      ),
    );

    expect(statuses(responses)).toEqual([201, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
    for (const response of responses.filter(({ status }) => status === 409)) {
      expect(response.body.error).toMatchObject({
        code: 'OUT_OF_STOCK',
        details: { items: [{ productId: 'prod_last_armchair', requested: 1, available: 0 }] },
      });
    }
    expect(await stockOf('prod_last_armchair')).toBe(0);
    expect(await db.order.count()).toBe(1);
    expect(await db.orderLine.count()).toBe(1);
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it('never sells more than the stock when orders compete for several units', async () => {
    // 5 sofas in stock; 8 orders of 2 each: exactly 2 can succeed, 1 sofa is left.
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        create({ email: EMAILS[i % EMAILS.length], items: [item('prod_velvet_sofa', 2)] }),
      ),
    );

    expect(statuses(responses)).toEqual([201, 201, 409, 409, 409, 409, 409, 409]);
    expect(await stockOf('prod_velvet_sofa')).toBe(1);
    expect(await db.order.count()).toBe(2);
  });

  it('gives a coupon to exactly one of two simultaneous orders and returns the loser stock', async () => {
    const [table, sofa] = await Promise.all([
      create({
        email: 'alice@example.test',
        items: [item('prod_oak_table'), item('prod_headphones', 2)],
        couponCode: 'SOFA20',
      }),
      create({
        email: 'alice@example.test',
        items: [item('prod_velvet_sofa'), item('prod_headphones', 3)],
        couponCode: 'SOFA20',
      }),
    ]);

    expect(statuses([table, sofa])).toEqual([201, 409]);
    const tableWon = table.status === 201;
    const [winner, loser] = tableWon ? [table, sofa] : [sofa, table];
    expect(loser.body.error.code).toBe('COUPON_ALREADY_USED');

    const coupon = await db.discountCoupon.findUniqueOrThrow({
      where: { customerId_code: { customerId: 'cus_alice', code: 'SOFA20' } },
    });
    expect(coupon.reservedByOrderId).toBe(winner.body.id);
    // Seed stock: table 12, sofa 5, headphones 30. Only the winner's quantities are taken.
    expect(await stockOf('prod_oak_table')).toBe(tableWon ? 11 : 12);
    expect(await stockOf('prod_velvet_sofa')).toBe(tableWon ? 5 : 4);
    expect(await stockOf('prod_headphones')).toBe(tableWon ? 28 : 27);
    expect(await db.order.count()).toBe(1);
    expect(await db.outboxEvent.count()).toBe(1);
  });

  it.each([
    [
      'plenty of stock',
      { email: 'alice@example.test', items: [item('prod_oak_table', 2)], couponCode: 'SOFA20' },
      'prod_oak_table',
      10, // 12 - 2, taken once
    ],
    [
      'the last unit, which the duplicates cannot take again',
      { email: 'alice@example.test', items: [item('prod_last_armchair')] },
      'prod_last_armchair',
      0,
    ],
  ])(
    'creates one order for 5 simultaneous requests with the same key (%s)',
    async (_name, body, productId, stockLeft) => {
      const key = newKey();

      const responses = await Promise.all(Array.from({ length: 5 }, () => create(body, key)));

      expect(statuses(responses)).toEqual([200, 200, 200, 200, 201]);
      expect(new Set(responses.map((response) => response.body.id as string)).size).toBe(1);
      expect(await db.order.count()).toBe(1);
      expect(await db.outboxEvent.count()).toBe(1);
      expect(await stockOf(productId)).toBe(stockLeft);
    },
  );

  it('does not deadlock when orders list the same products in opposite order', async () => {
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) => {
        const items = [item('prod_headphones'), item('prod_usb_cable'), item('prod_desk_lamp')];
        return create({
          email: EMAILS[i % EMAILS.length],
          items: i % 2 === 0 ? items : items.reverse(),
        });
      }),
    );

    expect(statuses(responses)).toEqual(Array.from({ length: 10 }, () => 201));
    expect(await stockOf('prod_headphones')).toBe(20); // 30 - 10
    expect(await stockOf('prod_usb_cable')).toBe(90); // 100 - 10
    expect(await stockOf('prod_desk_lamp')).toBe(30); // 40 - 10
    expect(await db.outboxEvent.count()).toBe(10);
  });

  describe('proven overlap', () => {
    const lockProduct = (id: string) =>
      Prisma.sql`SELECT 1 FROM "Product" WHERE "id" = ${id} FOR UPDATE`;

    it('sells the last unit once to 5 orders that all wait on the product row', async () => {
      const responses = await releaseTogether(lockProduct('prod_last_armchair'), 5, () =>
        Promise.all(EMAILS.map((email) => create({ email, items: [item('prod_last_armchair')] }))),
      );

      expect(statuses(responses)).toEqual([201, 409, 409, 409, 409]);
      for (const response of responses.filter(({ status }) => status === 409)) {
        expect(response.body.error.code).toBe('OUT_OF_STOCK');
      }
      expect(await stockOf('prod_last_armchair')).toBe(0);
      expect(await db.order.count()).toBe(1);
      expect(await db.outboxEvent.count()).toBe(1);
    });

    it('gives a coupon to one of 5 orders that all wait on the coupon row', async () => {
      // A different product each, so the coupon row is the only row they share.
      const products = [
        'prod_oak_table',
        'prod_velvet_sofa',
        'prod_headphones',
        'prod_usb_cable',
        'prod_desk_lamp',
      ];
      const before = await Promise.all(products.map(stockOf));
      const lockCoupon = Prisma.sql`
        SELECT 1 FROM "DiscountCoupon"
        WHERE "customerId" = 'cus_alice' AND "code" = 'WELCOME10' FOR UPDATE`;

      const responses = await releaseTogether(lockCoupon, 5, () =>
        Promise.all(
          products.map((productId) =>
            create({
              email: 'alice@example.test',
              items: [item(productId)],
              couponCode: 'WELCOME10',
            }),
          ),
        ),
      );

      expect(statuses(responses)).toEqual([201, 409, 409, 409, 409]);
      for (const response of responses.filter(({ status }) => status === 409)) {
        expect(response.body.error.code).toBe('COUPON_ALREADY_USED');
      }
      const winner = responses.findIndex(({ status }) => status === 201);
      const coupon = await db.discountCoupon.findUniqueOrThrow({
        where: { customerId_code: { customerId: 'cus_alice', code: 'WELCOME10' } },
      });
      expect(coupon.reservedByOrderId).toBe(responses[winner]!.body.id);
      // Only the winner keeps its stock; the losers gave theirs back.
      const after = await Promise.all(products.map(stockOf));
      expect(after).toEqual(before.map((stock, index) => (index === winner ? stock - 1 : stock)));
      expect(await db.order.count()).toBe(1);
      expect(await db.outboxEvent.count()).toBe(1);
    });

    it('creates one order for the same request sent twice at once with one key', async () => {
      const key = newKey();
      const body = { email: 'alice@example.test', items: [item('prod_oak_table', 2)] };

      const responses = await releaseTogether(lockProduct('prod_oak_table'), 2, () =>
        Promise.all([create(body, key), create(body, key)]),
      );

      // Both took stock in their transactions; the second failed on the key,
      // rolled back, and found the first order: a replay, not a second order.
      expect(statuses(responses)).toEqual([200, 201]);
      expect(responses[0]!.body.id).toBe(responses[1]!.body.id);
      expect(await db.order.count()).toBe(1);
      expect(await db.outboxEvent.count()).toBe(1);
      expect(await stockOf('prod_oak_table')).toBe(12 - 2);
    });

    it('accepts one of two different requests that share an idempotency key', async () => {
      const key = newKey();
      const quantities = [1, 2];

      const responses = await releaseTogether(lockProduct('prod_oak_table'), 2, () =>
        Promise.all(
          quantities.map((quantity) =>
            create({ email: 'alice@example.test', items: [item('prod_oak_table', quantity)] }, key),
          ),
        ),
      );

      expect(statuses(responses)).toEqual([201, 409]);
      const winner = responses.findIndex(({ status }) => status === 201);
      expect(responses[1 - winner]!.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await db.order.count()).toBe(1);
      expect(await db.outboxEvent.count()).toBe(1);
      // Seed stock 12: taken once, by the winner only.
      expect(await stockOf('prod_oak_table')).toBe(12 - quantities[winner]!);
    });
  });
});
