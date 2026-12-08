import type { Currency } from '@fena/shared';

/** Price in the given currency, or null when the product is not sold in it. */
export function priceFor(
  product: { gbpMinor: number | null; eurMinor: number | null },
  currency: Currency,
): number | null {
  return currency === 'GBP' ? product.gbpMinor : product.eurMinor;
}

/** Whether `quantity` units can be sold now: enough stock, or backorder allowed. */
export function canFulfil(
  product: { inStock: number; allowSellingWhenOutOfStock: boolean },
  quantity: number,
): boolean {
  return product.allowSellingWhenOutOfStock || quantity <= product.inStock;
}
