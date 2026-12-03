import { HttpStatus, Injectable } from '@nestjs/common';
import { DomainError } from '../common/domain-error';
import type { DbClient } from '../prisma/db-client';
import { byProductId } from './stock-lock-order';

export interface StockLine {
  productId: string;
  quantity: number;
}

/** 409 OUT_OF_STOCK listing every line that cannot be fulfilled. */
export function outOfStock(
  lines: { productId: string; productName: string; requested: number; available: number }[],
): DomainError {
  return new DomainError(
    'OUT_OF_STOCK',
    `Not enough stock for ${lines.map((line) => line.productName).join(', ')}`,
    HttpStatus.CONFLICT,
    {
      items: lines.map(({ productId, requested, available }) => ({
        productId,
        requested,
        available: Math.max(available, 0),
      })),
    },
  );
}

/**
 * The only code that changes `Product.inStock`. Both directions run inside
 * the caller's transaction and lock product rows in `byProductId` order, so
 * transactions that take and return stock at the same time cannot deadlock.
 */
@Injectable()
export class StockService {
  /**
   * Takes stock line by line. Each UPDATE checks and decrements in one
   * statement, under the row lock it takes, so two orders can never both get
   * the last unit: the WHERE clause is the oversell guard. Throws 409
   * OUT_OF_STOCK for the first line that cannot be taken; the caller's
   * transaction then rolls back the stock already taken.
   */
  async reserve(tx: DbClient, lines: (StockLine & { productName: string })[]): Promise<void> {
    for (const line of [...lines].sort(byProductId)) {
      const updated = await tx.$executeRaw`
        UPDATE "Product" SET "inStock" = "inStock" - ${line.quantity}
        WHERE "id" = ${line.productId}
          AND ("allowSellingWhenOutOfStock" = true OR "inStock" >= ${line.quantity})`;
      if (updated === 0) {
        const product = await tx.product.findUnique({
          where: { id: line.productId },
          select: { inStock: true },
        });
        throw outOfStock([{ ...line, requested: line.quantity, available: product?.inStock ?? 0 }]);
      }
    }
  }

  /**
   * Gives back the stock of an order that expired or was refunded. The caller
   * must make sure it happens once per order: this adds unconditionally.
   */
  async release(tx: DbClient, lines: StockLine[]): Promise<void> {
    for (const line of [...lines].sort(byProductId)) {
      await tx.$executeRaw`
        UPDATE "Product" SET "inStock" = "inStock" + ${line.quantity}
        WHERE "id" = ${line.productId}`;
    }
  }
}
