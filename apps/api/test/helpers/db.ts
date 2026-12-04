import { PrismaClient } from '@prisma/client';
import { seed } from '../../prisma/seed';

/** Direct database access for arranging and asserting in tests. */
export const db = new PrismaClient();

/** Empties every table and loads the seed data again. Call it in `beforeEach`. */
export async function resetDb(): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const names = tables.map(({ tablename }) => `"public"."${tablename}"`).join(', ');

  // Table names come from the catalog query above, not from user input.
  await db.$executeRawUnsafe(`TRUNCATE TABLE ${names} RESTART IDENTITY CASCADE`);
  await seed(db);
}

/**
 * The moment `offsetMs` from now on the database clock. Tests take "now" from
 * here, never from the host: the two clocks can be minutes apart (a Docker VM
 * falls behind after the laptop sleeps), and the database clock is the one
 * that decides deadlines.
 */
export async function dbNow(offsetMs = 0): Promise<Date> {
  const [row] = await db.$queryRaw<[{ now: Date }]>`
    SELECT now() + ${offsetMs}::int * interval '1 millisecond' AS "now"`;
  return row.now;
}

export async function closeDb(): Promise<void> {
  await db.$disconnect();
}
