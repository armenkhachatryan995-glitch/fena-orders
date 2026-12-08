import type { Prisma } from '@prisma/client';

/**
 * Anything queries can run on: the `PrismaService` itself or the client of an
 * interactive transaction. Services that must work inside a caller's
 * transaction take this as a parameter.
 */
export type DbClient = Prisma.TransactionClient;
