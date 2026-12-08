import type { Category } from '@fena/shared';
import { priceOrder } from './pricing';

/**
 * `priceOrder` against an exact reference in BigInt, on a few thousand
 * random orders. The examples in pricing.spec.ts show the rules; this shows
 * that no amount, quantity, coupon or VAT rate breaks them: per line, the
 * discount and the VAT are each rounded half up once, and the order totals
 * are the sums of the lines. Seeded, so a failure is reproducible.
 */

/** Small deterministic PRNG (mulberry32): the same seed gives the same orders. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** n / d rounded half up, for n >= 0: the reference rounding. */
const halfUp = (n: bigint, d: bigint): bigint => (n * 2n + d) / (2n * d);

const same = (a: number[], b: number[]) => a.every((value, index) => value === b[index]);

const ORDERS = 3_000;
const INT4_MAX = 2_147_483_647;
const CATEGORIES: Category[] = ['furniture', 'electronics', null];

describe('priceOrder against an exact BigInt reference', () => {
  it(`agrees on ${ORDERS} random orders`, () => {
    const next = random(20261207);
    const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
    const pick = <T>(values: readonly T[]): T => values[between(0, values.length - 1)] as T;
    let checked = 0;
    const mismatches: unknown[] = [];

    for (let order = 0; order < ORDERS; order++) {
      const lines = Array.from({ length: between(1, 50) }, (_, index) => ({
        productId: `p${index}`,
        // Tiny prices find rounding edges, large ones find overflow.
        unitPriceMinor: next() < 0.3 ? between(0, 3) : between(0, 100_000),
        quantity: next() < 0.2 ? 999 : between(1, 999),
        category: pick(CATEGORIES),
      }));
      const vatRateBps = pick([2000, 2300]);
      const coupon =
        next() < 0.8
          ? {
              bps: pick([1, 550, 1250, 3333, 10_000, between(1, 10_000)]),
              category: pick(CATEGORIES),
            }
          : null;

      const priced = priceOrder({ lines, vatRateBps, coupon });
      // Orders past the integer columns are refused before they are stored.
      if (priced.totalMinor > INT4_MAX || priced.subtotalMinor > INT4_MAX) continue;
      checked++;

      const sums = { subtotal: 0n, discount: 0n, vat: 0n, total: 0n };
      for (const line of priced.lines) {
        const subtotal = BigInt(line.unitPriceMinor) * BigInt(line.quantity);
        const eligible = coupon && (coupon.category === null || coupon.category === line.category);
        const discount = eligible ? halfUp(subtotal * BigInt(coupon.bps), 10_000n) : 0n;
        const net = subtotal - discount;
        const vat = halfUp(net * BigInt(vatRateBps), 10_000n);
        const got = [line.subtotalMinor, line.discountMinor, line.netMinor, line.vatMinor];
        const want = [subtotal, discount, net, vat, net + vat].map(Number);
        if (!same([...got, line.totalMinor], want)) mismatches.push({ order, line, want });
        sums.subtotal += subtotal;
        sums.discount += discount;
        sums.vat += vat;
        sums.total += net + vat;
      }
      const totals = [
        priced.subtotalMinor,
        priced.discountMinor,
        priced.vatMinor,
        priced.totalMinor,
      ];
      const want = [sums.subtotal, sums.discount, sums.vat, sums.total].map(Number);
      if (!same(totals, want)) mismatches.push({ order, totals, want });
    }

    // One expect at the end: thousands of them would make this test slow.
    expect(mismatches).toEqual([]);
    // Most orders are small enough to be stored: the check was not vacuous.
    expect(checked).toBeGreaterThan(ORDERS / 2);
  });
});
