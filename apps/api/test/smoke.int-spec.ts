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
