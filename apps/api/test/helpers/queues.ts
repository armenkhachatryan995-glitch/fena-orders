import { Queue } from 'bullmq';
import { QUEUE, type QueueName } from '../../src/queues/queue-names';

let queues: Record<QueueName, Queue> | undefined;

/** The test's own handles on the queues, for arranging and asserting. */
export function testQueues(): Record<QueueName, Queue> {
  queues ??= Object.fromEntries(
    Object.values(QUEUE).map((name) => [
      name,
      new Queue(name, { connection: { url: process.env.REDIS_URL } }),
    ]),
  ) as Record<QueueName, Queue>;
  return queues;
}

/** Removes every job of every queue. Call it in `beforeEach`, with no worker running. */
export async function resetQueues(): Promise<void> {
  await Promise.all(Object.values(testQueues()).map((queue) => queue.obliterate({ force: true })));
}

export async function closeQueues(): Promise<void> {
  if (!queues) return;
  await Promise.all(Object.values(queues).map((queue) => queue.close()));
  queues = undefined;
}

/** Connections that Redis has open right now, from every client. */
export async function redisConnectionCount(): Promise<number> {
  const client = await testQueues()[QUEUE.orderExpiry].client;
  const connected = /^connected_clients:(\d+)/m.exec(await client.info());
  if (!connected) throw new Error('Redis INFO did not report connected_clients');
  return Number(connected[1]);
}

/** Polls until `check` returns a value that is not undefined; fails after `timeoutMs`. */
export async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
