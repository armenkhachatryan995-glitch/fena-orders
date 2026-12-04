import type { JobsOptions } from 'bullmq';
import { QUEUE, type QueueName } from '../queues/queue-names';
import type { OutboxEventType, OutboxPayloads } from './outbox.service';

/** Where an outbox event goes: which queue, and the job to add there. */
export interface JobRoute {
  queue: QueueName;
  name: string;
  data: Record<string, unknown>;
  /**
   * `jobId` is fixed per order and kind of work, so publishing an event twice
   * (the relay delivers at least once) adds one job. It must not contain `:`,
   * which BullMQ rejects.
   */
  options: JobsOptions & { jobId: string };
}

export interface RouteConfig {
  emailMaxAttempts: number;
  emailBackoffMs: number;
}

const DEFAULT_RETRY = { attempts: 5, backoff: { type: 'exponential', delay: 1_000 } } as const;

type Routes = {
  [T in OutboxEventType]: {
    /** Null when the stored payload does not have the expected shape. */
    parse: (payload: Record<string, unknown>) => OutboxPayloads[T] | null;
    route: (payload: OutboxPayloads[T], config: RouteConfig, now: Date) => Omit<JobRoute, 'data'>;
  };
};

const orderIdOnly = (payload: Record<string, unknown>): { orderId: string } | null =>
  typeof payload.orderId === 'string' ? { orderId: payload.orderId } : null;

const ROUTES: Routes = {
  'order.created': {
    parse: ({ orderId, expiresAt }) =>
      typeof orderId === 'string' &&
      typeof expiresAt === 'string' &&
      !Number.isNaN(Date.parse(expiresAt))
        ? { orderId, expiresAt }
        : null,
    // `now` is the database clock, the one `expiresAt` was set on, so the
    // delay is the time really left even when this process's clock is wrong;
    // BullMQ counts a delay from the moment the job is added. The delay only
    // decides when the job wakes up: whether the order expires is decided in
    // the database, and a job that wakes early goes back to sleep for the time
    // left without using an attempt (see ExpiryProcessor).
    route: ({ orderId, expiresAt }, _config, now) => ({
      queue: QUEUE.orderExpiry,
      name: 'expire-order',
      options: {
        jobId: `expire-${orderId}`,
        delay: Math.max(0, Date.parse(expiresAt) - now.getTime()),
        ...DEFAULT_RETRY,
      },
    }),
  },
  'order.paid': {
    parse: orderIdOnly,
    route: ({ orderId }, config) => ({
      queue: QUEUE.email,
      name: 'send-order-confirmation',
      options: {
        jobId: `email-${orderId}`,
        attempts: config.emailMaxAttempts,
        backoff: { type: 'exponential', delay: config.emailBackoffMs },
      },
    }),
  },
  'refund.requested': {
    parse: orderIdOnly,
    route: ({ orderId }) => ({
      queue: QUEUE.refund,
      name: 'process-refund',
      options: { jobId: `refund-${orderId}`, ...DEFAULT_RETRY },
    }),
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The job an outbox event becomes. Null when the event type is unknown or its
 * payload is malformed: such a row can never be delivered, and the relay
 * dead-letters it.
 */
export function routeOutboxEvent(
  event: { type: string; payload: unknown },
  config: RouteConfig,
  /** The database clock; see ONE CLOCK in orders/payment-deadline.ts. */
  now: Date,
): JobRoute | null {
  if (!Object.hasOwn(ROUTES, event.type) || !isRecord(event.payload)) return null;

  const entry = ROUTES[event.type as OutboxEventType] as Routes[OutboxEventType];
  const payload = entry.parse(event.payload);
  if (!payload) return null;

  // `entry` and `payload` belong to the same event type; the union hides that.
  const route = (
    entry.route as (p: typeof payload, c: RouteConfig, n: Date) => Omit<JobRoute, 'data'>
  )(payload, config, now);
  return { ...route, data: { ...payload } };
}
