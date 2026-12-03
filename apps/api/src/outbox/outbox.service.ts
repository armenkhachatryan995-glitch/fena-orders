import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { DbClient } from '../prisma/db-client';

/** Events the relay turns into queue jobs. */
export interface OutboxPayloads {
  'order.created': { orderId: string; expiresAt: string };
  'order.paid': { orderId: string };
  'refund.requested': { orderId: string };
}
export type OutboxEventType = keyof OutboxPayloads;

@Injectable()
export class OutboxService {
  /**
   * Records an event in the caller's transaction, so it exists exactly when
   * the change it describes was committed. Only inserts a row: the relay in
   * the worker process delivers it to the queue.
   */
  async add<T extends OutboxEventType>(
    tx: DbClient,
    type: T,
    payload: OutboxPayloads[T],
  ): Promise<void> {
    await tx.outboxEvent.create({
      data: { type, payload: payload satisfies Prisma.InputJsonObject },
      select: { id: true },
    });
  }
}
