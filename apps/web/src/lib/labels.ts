import type { Category, Country } from '@fena/shared';
import { formatPercent } from './money';

/** Wording shared by several screens, kept in one place so it stays consistent. */

export const COUNTRY_NAMES: Record<Country, string> = {
  GB: 'United Kingdom',
  IE: 'Ireland',
};

/** `20% off furniture`; a coupon without a category discounts everything. */
export function describeDiscount(coupon: {
  discountPercentage: number;
  category: Category;
}): string {
  return `${formatPercent(coupon.discountPercentage)} off ${coupon.category ?? 'everything'}`;
}

/** The first block of an order id: enough to recognise an order in a list. */
export function shortId(id: string): string {
  return id.slice(0, 8);
}
