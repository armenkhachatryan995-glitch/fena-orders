/** Thrown by `withTimeout` when the work did not settle in time. */
export class TimeoutError extends Error {
  constructor(milliseconds: number) {
    super(`Timed out after ${Math.max(0, Math.round(milliseconds))} ms`);
    this.name = 'TimeoutError';
  }
}

/**
 * Settles like `work`, or rejects with `TimeoutError` after `milliseconds`
 * (at once when none are left).
 *
 * For calls to Redis: while Redis is down a BullMQ call neither resolves nor
 * rejects, because the shared connection has `maxRetriesPerRequest: null`
 * (BullMQ workers need it) and ioredis keeps the command in its offline
 * queue. The abandoned work is not cancelled: ioredis may still send it when
 * Redis returns, so only wrap calls that are safe to happen late.
 */
export function withTimeout<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(milliseconds)), Math.max(0, milliseconds));
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}
