import { QUEUE } from '../queues/queue-names';
import { routeOutboxEvent } from './outbox-routes';

const ORDER_ID = '0b0e4d1e-5c1f-4f0a-9d53-3d6f6f1b2a10';
const config = { emailMaxAttempts: 4, emailBackoffMs: 2_500 };
const now = new Date('2026-12-03T10:00:00.000Z');

describe('routeOutboxEvent', () => {
  it('routes order.created to a delayed expiry job that fires at the deadline', () => {
    const payload = { orderId: ORDER_ID, expiresAt: '2026-12-03T10:10:00.000Z' };

    expect(routeOutboxEvent({ type: 'order.created', payload }, config, now)).toEqual({
      queue: QUEUE.orderExpiry,
      name: 'expire-order',
      data: payload,
      options: {
        jobId: `expire-${ORDER_ID}`,
        delay: 600_000,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
      },
    });
  });

  it('uses no delay when the deadline has already passed', () => {
    const payload = { orderId: ORDER_ID, expiresAt: '2026-12-03T09:59:00.000Z' };

    const route = routeOutboxEvent({ type: 'order.created', payload }, config, now);

    expect(route?.options.delay).toBe(0);
  });

  it('routes order.paid to the email queue with the configured retries', () => {
    const payload = { orderId: ORDER_ID };

    expect(routeOutboxEvent({ type: 'order.paid', payload }, config, now)).toEqual({
      queue: QUEUE.email,
      name: 'send-order-confirmation',
      data: payload,
      options: {
        jobId: `email-${ORDER_ID}`,
        attempts: 4,
        backoff: { type: 'exponential', delay: 2_500 },
      },
    });
  });

  it('routes refund.requested to the refund queue', () => {
    const payload = { orderId: ORDER_ID };

    expect(routeOutboxEvent({ type: 'refund.requested', payload }, config, now)).toEqual({
      queue: QUEUE.refund,
      name: 'process-refund',
      data: payload,
      options: {
        jobId: `refund-${ORDER_ID}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 1_000 },
      },
    });
  });

  it('never puts a colon in a job id (BullMQ rejects it)', () => {
    const events = [
      { type: 'order.created', payload: { orderId: ORDER_ID, expiresAt: now.toISOString() } },
      { type: 'order.paid', payload: { orderId: ORDER_ID } },
      { type: 'refund.requested', payload: { orderId: ORDER_ID } },
    ];

    for (const event of events) {
      expect(routeOutboxEvent(event, config, now)?.options.jobId).not.toContain(':');
    }
  });

  it('has no route for an unknown event type', () => {
    expect(routeOutboxEvent({ type: 'order.teleported', payload: {} }, config, now)).toBeNull();
  });

  it.each([
    ['order.created', { orderId: ORDER_ID }],
    ['order.created', { orderId: ORDER_ID, expiresAt: 'not a date' }],
    ['order.paid', {}],
    ['order.paid', null],
    ['refund.requested', { orderId: 42 }],
  ])('has no route for %s with the malformed payload %j', (type, payload) => {
    expect(routeOutboxEvent({ type, payload }, config, now)).toBeNull();
  });
});
