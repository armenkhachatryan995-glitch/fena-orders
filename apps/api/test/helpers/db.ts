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

export async function closeDb(): Promise<void> {
  await db.$disconnect();
}
