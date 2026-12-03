/** The BullMQ queues. One name per kind of background work. */
export const QUEUE = {
  orderExpiry: 'order-expiry',
  email: 'email',
  refund: 'refund',
} as const;

export type QueueName = (typeof QUEUE)[keyof typeof QUEUE];
