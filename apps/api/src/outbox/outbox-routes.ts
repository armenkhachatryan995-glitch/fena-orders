import type { JobsOptions } from 'bullmq';
import { QUEUE, type QueueName } from '../queues/queue-names';
import type { OutboxPayloads } from './outbox-events';

/** Where an outbox event goes: which queue, and the job to add there. */
interface JobRoute {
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
  const { payload } = event;
  // Every event so far is about one order.
  if (!isRecord(payload) || typeof payload.orderId !== 'string') return null;
  const { orderId } = payload;

  switch (event.type) {
    case 'order.created': {
      const { expiresAt } = payload;
      if (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt))) return null;
      return {
        queue: QUEUE.orderExpiry,
        name: 'expire-order',
        data: { orderId, expiresAt } satisfies OutboxPayloads['order.created'],
        // `now` is the database clock, the one `expiresAt` was set on, so the
        // delay is the time really left even when this process's clock is
        // wrong; BullMQ counts a delay from the moment the job is added. The
        // delay only decides when the job wakes up: whether the order expires
        // is decided in the database, and a job that wakes early goes back to
        // sleep for the time left without using an attempt (see ExpiryProcessor).
        options: {
          jobId: `expire-${orderId}`,
          delay: Math.max(0, Date.parse(expiresAt) - now.getTime()),
          ...DEFAULT_RETRY,
        },
      };
    }
    case 'order.paid':
      return {
        queue: QUEUE.email,
        name: 'send-order-confirmation',
        data: { orderId } satisfies OutboxPayloads['order.paid'],
        options: {
          jobId: `email-${orderId}`,
          attempts: config.emailMaxAttempts,
          backoff: { type: 'exponential', delay: config.emailBackoffMs },
        },
      };
    case 'refund.requested':
      return {
        queue: QUEUE.refund,
        name: 'process-refund',
        data: { orderId } satisfies OutboxPayloads['refund.requested'],
        options: { jobId: `refund-${orderId}`, ...DEFAULT_RETRY },
      };
    default:
      return null;
  }
}
