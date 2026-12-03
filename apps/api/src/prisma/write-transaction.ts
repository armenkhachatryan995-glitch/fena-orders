import { Prisma } from '@prisma/client';

/**
 * Options for every transaction that changes orders, stock or coupons.
 * READ COMMITTED is named explicitly because the conditional-UPDATE guards
 * rely on it: a statement that waited for a row lock re-checks its WHERE
 * clause against the committed row instead of failing the transaction.
 * The limits: wait for a connection, then run.
 */
export const WRITE_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5_000,
  timeout: 10_000,
} as const;
