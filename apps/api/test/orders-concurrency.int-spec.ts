import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';

/**
 * Real parallel HTTP requests against a listening server. Every assertion
 * holds for any interleaving, so the tests are deterministic without sleeps
 * or hooks into the service.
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
});
