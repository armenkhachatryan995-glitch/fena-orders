import type { DbClient } from './db-client';

/**
 * The current time on the database clock. Inside a transaction this is the
 * moment the transaction started, the same `now()` the deadline was set from
 * and the pay and expire conditions compare with. Outside one it is the start
 * of this statement, which is the present. `now()` rather than
 * `clock_timestamp()`: one definition of "now" for every deadline decision.
 */
export async function databaseNow(db: DbClient): Promise<Date> {
  const [{ now }] = await db.$queryRaw<[{ now: Date }]>`SELECT now() AS "now"`;
  return now;
}
