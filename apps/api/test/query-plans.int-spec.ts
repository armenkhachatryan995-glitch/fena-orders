import { closeDb, db, resetDb } from './helpers/db';

/**
 * The hot queries are served by an index, in index order: no full scan and
 * no sort of everything that matches. The test tables hold a few rows, where
 * a sequential scan is cheapest, so the planner is told to avoid one (and bitmap scans); what is
 * checked is that a fitting index exists, not what the planner prefers at
 * this size. The SQL is the shape of the query in the code named above each.
 */
describe('query plans', () => {
  beforeAll(async () => {
    await resetDb();
  });

  afterAll(async () => {
    await closeDb();
  });

  const plan = async (sql: string): Promise<string> =>
    db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      // A bitmap scan reads the rows out of index order and sorts them after.
      await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan = off');
      const rows = await tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN ${sql}`);
      return rows.map((row) => row['QUERY PLAN']).join('\n');
    });

  it('relay (OutboxRelayService.tick): the oldest waiting rows, from the partial index', async () => {
    const shown = await plan(`
      SELECT "id" FROM "OutboxEvent"
      WHERE "publishedAt" IS NULL AND "failedAt" IS NULL
      ORDER BY "createdAt" LIMIT 50 FOR UPDATE SKIP LOCKED`);

    expect(shown).toContain('OutboxEvent_waiting_createdAt_idx');
    expect(shown).not.toMatch(/\bSort\b/);
  });

  it('system overview: the dead-letter count from the partial index', async () => {
    const shown = await plan(`SELECT count(*) FROM "OutboxEvent" WHERE "failedAt" IS NOT NULL`);

    expect(shown).toContain('OutboxEvent_dead_letter_idx');
  });

  it.each(['OutboxEvent', 'EmailNotification'])(
    'system overview: the newest %s rows without a sort',
    async (table) => {
      const shown = await plan(
        `SELECT "id" FROM "${table}" ORDER BY "createdAt" DESC, "id" DESC LIMIT 50`,
      );

      expect(shown).toContain(`${table}_createdAt_id_idx`);
      expect(shown).not.toMatch(/\bSort\b/);
    },
  );

  it('order list (OrderQueryService.listForCustomer): one page in index order, ties included', async () => {
    const shown = await plan(`
      SELECT "id" FROM "Order" WHERE "customerId" = 'cus_alice'
      ORDER BY "createdAt" DESC, "id" DESC LIMIT 20 OFFSET 0`);

    expect(shown).toContain('Order_customerId_createdAt_id_idx');
    expect(shown).not.toMatch(/\bSort\b/);
  });
});
