import type { Category } from '@fena/shared';

export interface PricingLineInput {
  productId: string;
  unitPriceMinor: number;
  quantity: number;
  category: Category;
}

export interface PricingCoupon {
  /** Discount in basis points: 550 = 5.5%. An integer from 1 to 10000. */
  bps: number;
  /** null = applies to every line. */
  category: Category;
}

export interface PricedLine extends PricingLineInput {
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface PricedOrder<L extends PricingLineInput = PricingLineInput> {
  lines: (L & PricedLine)[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
  /** False when a coupon was given but no line was eligible for it. */
  couponApplied: boolean;
}

/** Integer division rounding half up. All operands are non-negative integers. */
const divRoundHalfUp = (numerator: number, denominator: number): number =>
  Math.floor((numerator + Math.floor(denominator / 2)) / denominator);

const MAX_COUPON_BPS = 10_000;

/** Guards the integer arithmetic below. These are programming errors, not user errors. */
function assertValidInput(lines: PricingLineInput[], coupon?: PricingCoupon | null): void {
  if (coupon && !(Number.isInteger(coupon.bps) && coupon.bps > 0 && coupon.bps <= MAX_COUPON_BPS)) {
    throw new RangeError(
      `Coupon discount must be an integer from 1 to ${MAX_COUPON_BPS} basis points, got ${coupon.bps}`,
    );
  }
  for (const { productId, unitPriceMinor, quantity } of lines) {
    if (!Number.isSafeInteger(unitPriceMinor) || unitPriceMinor < 0) {
      throw new RangeError(
        `Line ${productId}: unit price must be a non-negative integer, got ${unitPriceMinor}`,
      );
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new RangeError(
        `Line ${productId}: quantity must be a positive integer, got ${quantity}`,
      );
    }
  }
}

/**
 * Prices an order: line total, then discount, then VAT on the discounted amount.
 * Rounding happens per line, so the order totals are always the sum of the lines.
 * All amounts are integer minor units; extra properties on a line are kept.
 */
export function priceOrder<L extends PricingLineInput>(input: {
  lines: L[];
  vatRateBps: number;
  coupon?: PricingCoupon | null;
}): PricedOrder<L> {
  const { lines, vatRateBps, coupon } = input;
  assertValidInput(lines, coupon);
  const couponBps = coupon?.bps ?? 0;
  let couponApplied = false;

  const priced = lines.map((l): L & PricedLine => {
    const subtotalMinor = l.unitPriceMinor * l.quantity;
    const eligible = !!coupon && (coupon.category === null || coupon.category === l.category);
    if (eligible) couponApplied = true;
    const discountMinor = eligible ? divRoundHalfUp(subtotalMinor * couponBps, 10_000) : 0;
    const netMinor = subtotalMinor - discountMinor;
    const vatMinor = divRoundHalfUp(netMinor * vatRateBps, 10_000);
    return {
      ...l,
      subtotalMinor,
      discountMinor,
      netMinor,
      vatMinor,
      totalMinor: netMinor + vatMinor,
    };
  });

  const sum = (key: 'subtotalMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor'): number =>
    priced.reduce((total, l) => total + l[key], 0);
  return {
    lines: priced,
    subtotalMinor: sum('subtotalMinor'),
    discountMinor: sum('discountMinor'),
    vatMinor: sum('vatMinor'),
    totalMinor: sum('totalMinor'),
    couponApplied,
  };
}
