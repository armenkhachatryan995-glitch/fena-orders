import { describe, expect, it } from 'vitest';
import type { Product } from '../api/types';
import { PRODUCTS } from '../test/fixtures';
import { availabilityText, maxQuantity } from './products';

const base = PRODUCTS.products[0] as Product;
const product = (overrides: Partial<Product>): Product => ({ ...base, ...overrides });

describe('maxQuantity (where the "+" button stops)', () => {
  it('stops at the stock when the product cannot be backordered', () => {
    expect(maxQuantity(product({ inStock: 3, backorderAllowed: false }))).toBe(3);
  });

  it('does not stop at the stock of a product that can be backordered', () => {
    // The server accepts 10 of these with 3 in stock; the stepper must too.
    expect(maxQuantity(product({ inStock: 3, backorderAllowed: true }))).toBe(999);
    expect(maxQuantity(product({ inStock: 0, backorder: true, backorderAllowed: true }))).toBe(999);
  });

  it('never goes above 999, the most the API accepts per product in one order', () => {
    expect(maxQuantity(product({ inStock: 5000, backorderAllowed: false }))).toBe(999);
    expect(maxQuantity(product({ inStock: 5000, backorderAllowed: true }))).toBe(999);
  });
});

describe('availabilityText', () => {
  it('says why a product cannot be ordered', () => {
    expect(
      availabilityText(
        product({
          priceMinor: null,
          orderable: false,
          reason: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
        }),
        'EUR',
      ),
    ).toBe('Not sold in EUR');
    expect(
      availabilityText(product({ inStock: 0, orderable: false, reason: 'OUT_OF_STOCK' }), 'GBP'),
    ).toBe('Out of stock');
  });

  it('shows the stock, or that a sold-out product ships later', () => {
    expect(availabilityText(product({ inStock: 12 }), 'GBP')).toBe('12 in stock');
    expect(
      availabilityText(product({ inStock: 0, backorder: true, backorderAllowed: true }), 'GBP'),
    ).toBe('Available on backorder');
  });
});
