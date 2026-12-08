import type { Prisma } from '@prisma/client';
import { db } from './db';

const POLL_MS = 20;
const WAIT_LIMIT_MS = 10_000;

/** Backends of the test database that are waiting for a lock right now. */
async function blockedBackends(): Promise<number> {
  const [row] = await db.$queryRaw<{ blocked: number }[]>`
    SELECT count(DISTINCT l.pid)::int AS blocked
    FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE NOT l.granted AND a.datname = current_database()`;
  return row?.blocked ?? 0;
}

/**
 * Resolves once `waiters` database backends are blocked on a lock; fails when
 * that does not happen within the limit.
 */
export async function waitForBlocked(waiters: number): Promise<void> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  let blocked = await blockedBackends();
  while (blocked < waiters) {
    if (Date.now() > deadline) {
      throw new Error(`Only ${blocked} of ${waiters} requests were waiting for the lock`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    blocked = await blockedBackends();
  }
}

/**
 * Makes requests overlap for certain instead of hoping that they do.
 *
 * Locks one row (`lockRow` must be a `SELECT ... FOR UPDATE` of an existing
 * row) in a transaction on the test's own connection, starts the requests,
 * waits until `waiters` database backends are blocked on a lock, and only
 * then commits. At that moment every request is inside its transaction and
 * has passed all its earlier reads, so they are released against each other
 * at the guarded statement. Use it with requests whose first contended row is
 * the locked one, so "blocked" can only mean "blocked on that row".
 *
 * Fails when fewer than `waiters` requests ever block: then nothing was proven.
 */
export async function releaseTogether<T>(
  lockRow: Prisma.Sql,
  waiters: number,
  start: () => Promise<T>,
): Promise<T> {
  let pending: Promise<T> | undefined;
  await db.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<unknown[]>(lockRow);
      if (locked.length !== 1) throw new Error(`Expected to lock 1 row, locked ${locked.length}`);

      pending = start();
      pending.catch(() => undefined); // reported by the caller's await below

      await waitForBlocked(waiters);
    },
    { timeout: WAIT_LIMIT_MS * 2 },
  );
  return pending as Promise<T>;
}
