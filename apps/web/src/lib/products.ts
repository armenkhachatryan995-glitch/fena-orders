import type { Currency } from '@fena/shared';
import type { Product } from '../api/types';
import { MAX_QUANTITY } from '../hooks/useBasket';

/**
 * How many units the "+" button allows. A convenience only: the server checks
 * stock again when it quotes and when it creates the order.
 */
export function maxQuantity(product: Product): number {
  // On backorder there is no stock to run out of; otherwise stop at the stock.
  return product.backorder ? MAX_QUANTITY : Math.min(product.inStock, MAX_QUANTITY);
}

/** `12 in stock`, or that it ships later, or why it cannot be ordered. */
export function availabilityText(product: Product, currency: Currency): string {
  if (product.reason === 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY') return `Not sold in ${currency}`;
  if (product.reason === 'OUT_OF_STOCK') return 'Out of stock';
  if (product.backorder) return 'Available on backorder';
  return `${product.inStock} in stock`;
}
