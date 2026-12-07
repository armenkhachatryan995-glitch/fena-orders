import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { PrismaService } from '../src/prisma/prisma.service';
import { closeDb, db, dbNow, resetDb } from './helpers/db';
import { setDeadline } from './helpers/orders';

describe('reading orders', () => {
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

  const item = (productId: string, quantity = 1) => ({ productId, quantity });
  const get = (path: string) => request(app.getHttpServer()).get(path);
  /** Places an order through the API and returns the response body. */
  const place = async (email: string, items: object[], couponCode?: string) => {
    const response = await request(app.getHttpServer())
      .post('/orders')
      .set('Idempotency-Key', `order-read-key-${++keyCounter}`)
      .send({ email, items, couponCode });
    expect(response.status).toBe(201);
    return response.body as { id: string; expiresAt: string; [field: string]: unknown };
  };
  /** On the database clock, like every time in these tests. */
  const minutesAgo = (minutes: number) => dbNow(-minutes * 60_000);

  describe('GET /orders', () => {
    const list = (query: Record<string, string | number>) => get('/orders').query(query);

    it("lists only the customer's orders, newest first, without lines", async () => {
      const oldest = await place('alice@example.test', [item('prod_headphones')]);
      const middle = await place('alice@example.test', [
        item('prod_oak_table'),
        item('prod_usb_cable', 3),
      ]);
      const newest = await place('alice@example.test', [item('prod_desk_lamp', 2)]);
      await place('emma@example.test', [item('prod_headphones')]);
      // Explicit, distinct creation times: the order of the list is not left to
      // timing, nor to which clock (Prisma's or the database's) stamped a row.
      const created = {
        [oldest.id]: await minutesAgo(30),
        [middle.id]: await minutesAgo(20),
        [newest.id]: await minutesAgo(10),
      };
      for (const [id, createdAt] of Object.entries(created)) {
        await db.order.update({ where: { id }, data: { createdAt } });
      }

      const response = await list({ email: 'alice@example.test' });

      expect(response.status).toBe(200);
      expect(response.body.meta).toEqual({ page: 1, pageSize: 20, total: 3 });
      // Headphones: 8999 + 20% VAT (1799.8 -> 1800) = 10799.
      // Table 34900 + VAT 6980 = 41880; cables 3735 + VAT 747 = 4482; together 46362.
      // Lamps: 2 x 2450 = 4900 + VAT 980 = 5880.
      expect(response.body.data).toEqual([
        {
          id: newest.id,
          createdAt: expect.any(String),
          totalMinor: 5880,
          currency: 'GBP',
          status: 'open',
          paymentStatus: 'pending',
          paymentDeadlinePassed: false,
          itemCount: 2,
          lineCount: 1,
        },
        {
          id: middle.id,
          createdAt: created[middle.id]!.toISOString(),
          totalMinor: 46362,
          currency: 'GBP',
          status: 'open',
          paymentStatus: 'pending',
          paymentDeadlinePassed: false,
          itemCount: 4,
          lineCount: 2,
        },
        {
          id: oldest.id,
          createdAt: created[oldest.id]!.toISOString(),
          totalMinor: 10799,
          currency: 'GBP',
          status: 'open',
          paymentStatus: 'pending',
          paymentDeadlinePassed: false,
          itemCount: 1,
          lineCount: 1,
        },
      ]);
    });

    it('counts the lines of the page only, never grouping every order line in the table', async () => {
      const queries: string[] = [];
      const logged = await createTestApp((builder) =>
        builder.overrideProvider(PrismaService).useFactory({
          factory: () => {
            const prisma = new PrismaService({ log: [{ emit: 'event', level: 'query' }] });
            prisma.$on('query' as never, (event: { query: string }) => queries.push(event.query));
            return prisma;
          },
        }),
      );
      try {
        await place('alice@example.test', [item('prod_oak_table'), item('prod_usb_cable', 3)]);
        queries.length = 0;

        const response = await request(logged.getHttpServer())
          .get('/orders')
          .query({ email: 'alice@example.test' });

        expect(response.body.data).toEqual([
          expect.objectContaining({ itemCount: 4, lineCount: 2 }),
        ]);
        const lineQueries = queries.filter((query) => query.includes('"OrderLine"'));
        expect(lineQueries).not.toHaveLength(0);
        // Prisma's `_count` joins a GROUP BY over the whole table (600 ms at
        // 3 million lines for a page of 20); the page's ids keep it on the index.
        for (const query of lineQueries) expect(query).toMatch(/"orderId" IN \(/);
      } finally {
        await logged.close();
      }
    });

    it('says when a pending order is past its deadline on the database clock, before the expiry has run', async () => {
      const overdue = await place('alice@example.test', [item('prod_headphones')]);
      const open = await place('alice@example.test', [item('prod_desk_lamp')]);
      await setDeadline(overdue.id, -1_000);

      const response = await list({ email: 'alice@example.test' });

      const passed = Object.fromEntries(
        response.body.data.map((row: { id: string; paymentDeadlinePassed: boolean }) => [
          row.id,
          row.paymentDeadlinePassed,
        ]),
      );
      expect(passed).toEqual({ [overdue.id]: true, [open.id]: false });
    });

    it('shows the current statuses', async () => {
      const order = await place('alice@example.test', [item('prod_headphones')]);
      await db.order.update({
        where: { id: order.id },
        data: { status: 'confirmed', paymentStatus: 'paid', paidAt: await dbNow() },
      });

      const response = await list({ email: 'alice@example.test' });

      expect(response.body.data).toEqual([
        expect.objectContaining({ id: order.id, status: 'confirmed', paymentStatus: 'paid' }),
      ]);
    });

    it('ignores the letter case of the email', async () => {
      await place('alice@example.test', [item('prod_headphones')]);

      const response = await list({ email: ' Alice@Example.TEST ' });

      expect(response.status).toBe(200);
      expect(response.body.meta.total).toBe(1);
    });

    it('returns an empty page for a customer without orders', async () => {
      const response = await list({ email: 'dmitri@example.test' });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ data: [], meta: { page: 1, pageSize: 20, total: 0 } });
    });

    it('answers 404 CUSTOMER_NOT_FOUND for an unknown email', async () => {
      const response = await list({ email: 'nobody@example.test' });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('CUSTOMER_NOT_FOUND');
    });

    describe('pagination', () => {
      /** 25 orders for Emma, one minute apart; `seq` 1 is the newest. */
      const seedOrders = async () => {
        const now = (await dbNow()).getTime();
        await db.order.createMany({
          data: Array.from({ length: 25 }, (_, i) => ({
            customerId: 'cus_emma',
            currency: 'GBP' as const,
            deliveryCountry: 'GB' as const,
            vatRateBps: 2000,
            subtotalMinor: 1000,
            discountMinor: 0,
            vatMinor: 200,
            totalMinor: 1200 + (i + 1),
            expiresAt: new Date(now + 600_000),
            idempotencyKey: `seeded-order-${i + 1}`,
            requestHash: 'not-used',
            createdAt: new Date(now - (i + 1) * 60_000),
          })),
        });
      };
      const totals = (body: { data: { totalMinor: number }[] }) =>
        body.data.map((row) => row.totalMinor - 1200);

      it('returns 20 orders by default', async () => {
        await seedOrders();

        const response = await list({ email: 'emma@example.test' });

        expect(response.body.meta).toEqual({ page: 1, pageSize: 20, total: 25 });
        expect(totals(response.body)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      });

      it('returns the requested page', async () => {
        await seedOrders();

        const second = await list({ email: 'emma@example.test', page: 2, pageSize: 10 });
        const third = await list({ email: 'emma@example.test', page: 3, pageSize: 10 });
        const beyond = await list({ email: 'emma@example.test', page: 4, pageSize: 10 });

        expect(second.body.meta).toEqual({ page: 2, pageSize: 10, total: 25 });
        expect(totals(second.body)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
        expect(totals(third.body)).toEqual([21, 22, 23, 24, 25]);
        expect(beyond.status).toBe(200);
        expect(beyond.body).toEqual({ data: [], meta: { page: 4, pageSize: 10, total: 25 } });
      });

      it('accepts a page size of 100', async () => {
        await seedOrders();

        const response = await list({ email: 'emma@example.test', pageSize: 100 });

        expect(response.status).toBe(200);
        expect(response.body.data).toHaveLength(25);
      });

      it.each([
        ['pageSize', '101'],
        ['pageSize', '0'],
        ['pageSize', 'ten'],
        ['pageSize', '1.5'],
        ['page', '0'],
        ['page', '-1'],
        ['page', 'x'],
      ])('answers 422 for %s=%s', async (field, value) => {
        const response = await list({ email: 'emma@example.test', [field]: value });

        expect(response.status).toBe(422);
        expect(response.body.error).toMatchObject({
          code: 'VALIDATION_FAILED',
          details: [expect.objectContaining({ field })],
        });
      });

      it('answers 422 without an email', async () => {
        const response = await get('/orders');

        expect(response.status).toBe(422);
        expect(response.body.error.details).toEqual([expect.objectContaining({ field: 'email' })]);
      });
    });
  });

  describe('GET /orders/:id', () => {
    const basket = [item('prod_oak_table'), item('prod_usb_cable', 3)];

    it('returns the order exactly as order creation returned it', async () => {
      const created = await place('alice@example.test', basket, 'SOFA20');

      const response = await get(`/orders/${created.id}`);

      expect(response.status).toBe(200);
      const { secondsUntilExpiry, ...body } = response.body;
      const { secondsUntilExpiry: _atCreation, ...createdBody } = created;
      expect(body).toEqual(createdBody);
      expect(secondsUntilExpiry).toBeGreaterThanOrEqual(598);
      expect(secondsUntilExpiry).toBeLessThanOrEqual(600);
      // Hand-computed in orders-create.int-spec.ts.
      expect(body).toMatchObject({
        status: 'open',
        paymentStatus: 'pending',
        coupon: { code: 'SOFA20', discountPercentage: 20, category: 'furniture' },
        subtotalMinor: 38635,
        discountMinor: 6980,
        vatMinor: 6331,
        totalMinor: 37986,
        availableActions: ['pay'],
      });
      expect(body.lines).toHaveLength(2);
    });

    it('offers no action for a pending order past its expiry, before the expiry job ran', async () => {
      const created = await place('alice@example.test', basket);
      await setDeadline(created.id, -1_000);

      const response = await get(`/orders/${created.id}`);

      expect(response.body).toMatchObject({
        paymentStatus: 'pending',
        secondsUntilExpiry: 0,
        availableActions: [],
      });
    });

    it('offers refund for a paid order and shows payment attempts and the email state', async () => {
      const created = await place('alice@example.test', basket);
      const paidAt = await minutesAgo(1);
      await db.order.update({
        where: { id: created.id },
        data: { status: 'confirmed', paymentStatus: 'paid', paidAt },
      });
      await db.paymentAttempt.createMany({
        data: [
          {
            orderId: created.id,
            outcome: 'failed',
            failureReason: 'Simulated decline',
            idempotencyKey: 'attempt-1',
            createdAt: await minutesAgo(2),
          },
          {
            orderId: created.id,
            outcome: 'succeeded',
            idempotencyKey: 'attempt-2',
            createdAt: paidAt,
          },
        ],
      });
      await db.emailNotification.create({
        data: {
          orderId: created.id,
          type: 'order_confirmation',
          status: 'failed',
          attempts: 2,
          lastError: 'SMTP down',
        },
      });

      const response = await get(`/orders/${created.id}`);

      expect(response.body).toMatchObject({
        status: 'confirmed',
        paymentStatus: 'paid',
        paidAt: paidAt.toISOString(),
        secondsUntilExpiry: 0,
        availableActions: ['refund'],
        refund: null,
      });
      // Newest first.
      expect(response.body.paymentAttempts).toEqual([
        {
          id: expect.any(String),
          outcome: 'succeeded',
          failureReason: null,
          createdAt: paidAt.toISOString(),
        },
        {
          id: expect.any(String),
          outcome: 'failed',
          failureReason: 'Simulated decline',
          createdAt: expect.any(String),
        },
      ]);
      expect(response.body.emails).toEqual([
        {
          type: 'order_confirmation',
          status: 'failed',
          attempts: 2,
          sentAt: null,
        },
      ]);
      // The raw mail server error can name internal hosts: it is not public.
      expect(JSON.stringify(response.body)).not.toContain('SMTP down');
    });

    it("does not return the customer's email: the order id is the only thing needed to read it", async () => {
      const created = await place('alice@example.test', basket);

      const response = await get(`/orders/${created.id}`);

      expect(response.status).toBe(200);
      expect(response.body.customer).toEqual({ name: 'Alice Carter' });
      expect(JSON.stringify(response.body)).not.toContain('alice@example.test');
    });

    it('shows the refund and offers no action while it is pending', async () => {
      const created = await place('alice@example.test', basket);
      const requestedAt = await minutesAgo(1);
      await db.order.update({
        where: { id: created.id },
        data: { status: 'confirmed', paymentStatus: 'refund_pending', paidAt: await minutesAgo(5) },
      });
      // Table 34900 + VAT 6980; cables 3735 + VAT 747: total 46362.
      await db.refund.create({
        data: { orderId: created.id, amountMinor: 46362, requestedAt },
      });

      const response = await get(`/orders/${created.id}`);

      expect(response.body).toMatchObject({
        paymentStatus: 'refund_pending',
        availableActions: [],
        refund: {
          status: 'pending',
          amountMinor: 46362,
          requestedAt: requestedAt.toISOString(),
          completedAt: null,
        },
      });
    });

    it.each([
      ['expired', 'cancelled'],
      ['refunded', 'confirmed'],
    ] as const)('offers no action for a %s order', async (paymentStatus, status) => {
      const created = await place('alice@example.test', basket);
      await db.order.update({ where: { id: created.id }, data: { paymentStatus, status } });

      const response = await get(`/orders/${created.id}`);

      expect(response.body).toMatchObject({
        paymentStatus,
        status,
        secondsUntilExpiry: 0,
        availableActions: [],
      });
    });

    it.each([
      ['an unknown id', '2f1c9a52-7d1b-4c7e-9d59-0c8f6c0e2a11'],
      ['an id that is not a UUID', 'not-a-uuid'],
      ['an idempotency key instead of an id', 'order-read-key-1'],
    ])('answers 404 ORDER_NOT_FOUND for %s', async (_name, id) => {
      await place('alice@example.test', basket);

      const response = await get(`/orders/${id}`);

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe('ORDER_NOT_FOUND');
    });
  });
});
