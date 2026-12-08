import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './helpers/app';
import { closeDb, db, resetDb } from './helpers/db';

describe('integration harness', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
    await closeDb();
  });

  it('boots the app against the test containers', async () => {
    const response = await request(app.getHttpServer()).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('sends the basic security headers on every answer, errors included', async () => {
    for (const path of ['/health', '/does-not-exist']) {
      const response = await request(app.getHttpServer()).get(path);

      expect(response.headers).toMatchObject({
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
      });
    }
  });

  it('does not tell the world it runs on Express', async () => {
    const response = await request(app.getHttpServer()).get('/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('answers an oversized body with 413 PAYLOAD_TOO_LARGE, not a 500', async () => {
    const response = await request(app.getHttpServer())
      .post('/orders/quote')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'alice@example.test', padding: 'x'.repeat(200 * 1024) }));

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large' },
    });
  });

  it('answers a body that is not JSON with 400 BAD_REQUEST', async () => {
    const response = await request(app.getHttpServer())
      .post('/orders/quote')
      .set('Content-Type', 'application/json')
      .send('{"email": ');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('BAD_REQUEST');
  });

  it('uses the same error contract as production', async () => {
    const response = await request(app.getHttpServer()).get('/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: { code: 'NOT_FOUND', message: expect.any(String) },
    });
  });

  it('resets the database to the seed data', async () => {
    await resetDb();
    await db.customer.update({
      where: { id: 'cus_alice' },
      data: { completedOrdersCount: 7 },
    });
    await db.systemSetting.create({ data: { key: 'leftover', value: 'x' } });

    await resetDb();

    expect(await db.customer.count()).toBe(5);
    expect(await db.product.count()).toBe(10);
    expect(await db.systemSetting.count()).toBe(0);
    const alice = await db.customer.findUniqueOrThrow({ where: { id: 'cus_alice' } });
    expect(alice.completedOrdersCount).toBe(0);
  });
});
