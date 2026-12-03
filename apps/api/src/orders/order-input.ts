import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../common/domain-error';
import { normalizeEmail } from '../common/normalize-email';
import type { ValidationDetail } from '../common/validation';

export const MAX_ORDER_ITEMS = 50;
export const MAX_ITEM_QUANTITY = 999;

/** An order request as the client sends it. */
export interface OrderInput {
  email: string;
  items: { productId: string; quantity: number }[];
  couponCode?: string | null;
}

/** The canonical form of an order request: equal requests normalise to equal values. */
export interface NormalizedOrderInput {
  email: string;
  /** One entry per product, quantities summed, first-appearance order kept. */
  items: { productId: string; quantity: number }[];
  couponCode: string | null;
}

/** Coupon codes are stored uppercase; compare them the same way. */
export const normalizeCouponCode = (code: string): string => code.trim().toUpperCase();

/**
 * Lowercases the email, uppercases the coupon code and merges entries for the
 * same product. The per-entry quantity limit also applies to the merged
 * quantity: 422 VALIDATION_FAILED naming the product otherwise.
 */
export function normalizeOrderInput(input: OrderInput): NormalizedOrderInput {
  const quantities = new Map<string, number>();
  for (const { productId, quantity } of input.items) {
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
  }

  const tooMany = [...quantities]
    .filter(([, quantity]) => quantity > MAX_ITEM_QUANTITY)
    .map(([productId]): ValidationDetail => ({
      field: 'items',
      messages: [`total quantity of ${productId} must not be greater than ${MAX_ITEM_QUANTITY}`],
      productId,
    }));
  if (tooMany.length > 0) {
    throw new DomainError(
      'VALIDATION_FAILED',
      'Request validation failed',
      HttpStatus.UNPROCESSABLE_ENTITY,
      tooMany,
    );
  }

  return {
    email: normalizeEmail(input.email),
    items: [...quantities].map(([productId, quantity]) => ({ productId, quantity })),
    couponCode: input.couponCode ? normalizeCouponCode(input.couponCode) : null,
  };
}

/**
 * Sorts by product id, comparing code units: the result does not depend on the
 * locale of the machine, so every API instance produces the same order.
 */
export const byProductId = (a: { productId: string }, b: { productId: string }): number =>
  a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0;

/**
 * SHA-256 of the canonical request, stored with the order. A repeated
 * idempotency key is a replay only when the hashes match. Items are sorted so
 * the order in which the client lists products does not matter.
 */
export function hashOrderInput({ email, items, couponCode }: NormalizedOrderInput): string {
  const canonical = {
    email,
    items: [...items].sort(byProductId).map(({ productId, quantity }) => [productId, quantity]),
    couponCode,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
