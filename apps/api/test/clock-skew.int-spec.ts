import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { restoreAppClock, shiftAppClock } from './helpers/clock';
import { closeDb, db, resetDb } from './helpers/db';
import { setDeadline } from './helpers/orders';
import { TEST_ENV } from './helpers/test-env';

const HOUR_MS = 3_600_000;
const EXPIRY_SECONDS = Number(TEST_ENV.ORDER_EXPIRY_SECONDS);

/**
 * ONE CLOCK, seen from the API: an instance whose clock is wrong must still
 * report the deadline of an order as the database sees it, because the
 * database decides whether a payment is accepted.
 */
describe('an API instance whose clock disagrees with the database', () => {
  let app: INestApplication;
  let keyCounter = 0;

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb();
  });

  afterEach(() => {
    restoreAppClock();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  const newKey = () => `clock-skew-key-${++keyCounter}`;
  const place = () =>
    request(app.getHttpServer())
      .post('/orders')
      .set('Idempotency-Key', newKey())
      .send({
        email: 'alice@example.test',
        items: [{ productId: 'prod_headphones', quantity: 1 }],
      });
  const detail = (id: string) => request(app.getHttpServer()).get(`/orders/${id}`);
  const pay = (id: string) =>
    request(app.getHttpServer())
      .post(`/orders/${id}/payments`)
      .set('Idempotency-Key', newKey())
      .send({ outcome: 'succeed' });

  const expectFullWindow = (body: { secondsUntilExpiry: number; availableActions: string[] }) => {
    expect(body.availableActions).toEqual(['pay']);
    expect(body.secondsUntilExpiry).toBeGreaterThanOrEqual(EXPIRY_SECONDS - 10);
    expect(body.secondsUntilExpiry).toBeLessThanOrEqual(EXPIRY_SECONDS);
  };

  it.each([
    ['an hour ahead', HOUR_MS],
    ['an hour behind', -HOUR_MS],
  ])('shows a new order as payable for the full window when it is %s', async (_label, offset) => {
    shiftAppClock(offset);

    const created = await place();
    expect(created.status).toBe(201);
    expectFullWindow(created.body);

    const read = await detail(created.body.id as string);
    expect(read.status).toBe(200);
    expectFullWindow(read.body);

    const paid = await pay(created.body.id as string);
    expect(paid.status).toBe(201);
    expect(paid.body.order).toMatchObject({
      paymentStatus: 'paid',
      secondsUntilExpiry: 0,
      availableActions: ['refund'],
    });
  });

  it('shows an order past its deadline as not payable when it is an hour behind', async () => {
    const created = await place();
    await setDeadline(created.body.id as string, -1_000);
    shiftAppClock(-HOUR_MS);

    const read = await detail(created.body.id as string);

    expect(read.body).toMatchObject({
      paymentStatus: 'pending',
      secondsUntilExpiry: 0,
      availableActions: [],
    });
    const refused = await pay(created.body.id as string);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ORDER_EXPIRED');
  });

  it('counts down an order that is about to expire when it is an hour ahead', async () => {
    const created = await place();
    await setDeadline(created.body.id as string, 30_000);
    shiftAppClock(HOUR_MS);

    const read = await detail(created.body.id as string);

    expect(read.body.availableActions).toEqual(['pay']);
    expect(read.body.secondsUntilExpiry).toBeGreaterThanOrEqual(20);
    expect(read.body.secondsUntilExpiry).toBeLessThanOrEqual(30);
  });

  /**
   * Prisma fills `@default(now())` in its query engine, with the clock of the
   * host it runs on, and sends the value with the INSERT. `shiftAppClock`
   * cannot show that (the engine is native code and does not read the faked
   * `Date`), so this checks the stronger property instead: each timestamp is
   * exactly the `now()` of the transaction that wrote it, the moment the
   * deadline and the status changes of that transaction were taken from.
   */
  it('dates the order, its payment, its refund, its email and their events with the database now() of their transaction', async () => {
    const created = await place();
    const id = created.body.id as string;
    expect((await pay(id)).status).toBe(201);
    expect((await request(app.getHttpServer()).post(`/orders/${id}/refund`)).status).toBe(202);

    const order = await db.order.findUniqueOrThrow({
      where: { id },
      include: { paymentAttempts: true, refund: true, emails: true },
    });
    const [createdEvent, paidEvent, refundEvent] = await db.outboxEvent.findMany({
      orderBy: { createdAt: 'asc' },
    });
    const paidAt = order.paidAt?.getTime();

    // Within 1 ms: `expiresAt` passes through a JS Date (truncated to the
    // millisecond), `createdAt` is rounded to it by the column.
    const window = order.expiresAt.getTime() - order.createdAt.getTime();
    expect(Math.abs(window - EXPIRY_SECONDS * 1_000)).toBeLessThanOrEqual(1);
    expect(createdEvent?.createdAt).toEqual(order.createdAt);
    expect(order.paymentAttempts.map((attempt) => attempt.createdAt.getTime())).toEqual([paidAt]);
    expect(order.emails.map((email) => email.createdAt.getTime())).toEqual([paidAt]);
    expect(paidEvent?.createdAt.getTime()).toBe(paidAt);
    // The refund request set `updatedAt` with now() in its transaction.
    expect(order.refund?.requestedAt).toEqual(order.updatedAt);
    expect(refundEvent?.createdAt).toEqual(order.updatedAt);
  });
});
