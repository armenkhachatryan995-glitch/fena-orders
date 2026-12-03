import type { Category } from '@fena/shared';
import { priceOrder } from './pricing';

const line = (unitPriceMinor: number, quantity: number, category: Category = null) => ({
  productId: 'p',
  unitPriceMinor,
  quantity,
  category,
});

describe('priceOrder', () => {
  it('applies GB VAT with no coupon', () => {
    const r = priceOrder({ lines: [line(1000, 2)], vatRateBps: 2000 });
    expect(r).toMatchObject({
      subtotalMinor: 2000,
      discountMinor: 0,
      vatMinor: 400,
      totalMinor: 2400,
    });
  });

  it('applies IE VAT', () => {
    expect(priceOrder({ lines: [line(1000, 1)], vatRateBps: 2300 }).vatMinor).toBe(230);
  });

  it('discounts before VAT', () => {
    const r = priceOrder({
      lines: [line(1000, 1)],
      vatRateBps: 2000,
      coupon: { bps: 1000, category: null },
    });
    expect(r).toMatchObject({ discountMinor: 100, vatMinor: 180, totalMinor: 1080 });
  });

  it('category coupon discounts only matching lines', () => {
    const r = priceOrder({
      lines: [line(1000, 1, 'furniture'), line(1000, 1, 'electronics'), line(1000, 1, null)],
      vatRateBps: 2000,
      coupon: { bps: 2000, category: 'furniture' },
    });
    expect(r.lines.map((l) => l.discountMinor)).toEqual([200, 0, 0]);
  });

  it('rounds half up per line', () => {
    // 999 * 15% = 149.85 -> 150; net 849; VAT 20% = 169.8 -> 170
    const r = priceOrder({
      lines: [line(999, 1)],
      vatRateBps: 2000,
      coupon: { bps: 1500, category: null },
    });
    expect(r.lines[0]).toMatchObject({
      discountMinor: 150,
      netMinor: 849,
      vatMinor: 170,
      totalMinor: 1019,
    });
  });

  it('supports decimal percentages', () => {
    // 1000 * 5.5% = 55
    expect(
      priceOrder({
        lines: [line(1000, 1)],
        vatRateBps: 2000,
        coupon: { bps: 550, category: null },
      }).discountMinor,
    ).toBe(55);
  });

  it('order totals always equal the sum of lines', () => {
    const r = priceOrder({
      lines: [line(333, 3), line(1999, 7), line(1, 1)],
      vatRateBps: 2300,
      coupon: { bps: 1250, category: null },
    });
    const sum = (k: 'subtotalMinor' | 'discountMinor' | 'vatMinor' | 'totalMinor') =>
      r.lines.reduce((a, l) => a + l[k], 0);
    expect(r.subtotalMinor).toBe(sum('subtotalMinor'));
    expect(r.discountMinor).toBe(sum('discountMinor'));
    expect(r.vatMinor).toBe(sum('vatMinor'));
    expect(r.totalMinor).toBe(sum('totalMinor'));
    expect(r.totalMinor).toBe(r.subtotalMinor - r.discountMinor + r.vatMinor);
  });

  it('a 100% coupon leaves nothing to pay and no VAT', () => {
    const r = priceOrder({
      lines: [line(1000, 2)],
      vatRateBps: 2000,
      coupon: { bps: 10_000, category: null },
    });
    expect(r).toMatchObject({
      subtotalMinor: 2000,
      discountMinor: 2000,
      vatMinor: 0,
      totalMinor: 0,
    });
    expect(r.lines[0]).toMatchObject({ netMinor: 0, vatMinor: 0 });
  });

  it.each([10_001, 0, -500, 550.5, Number.NaN])('rejects a coupon of %p basis points', (bps) => {
    expect(() =>
      priceOrder({ lines: [line(1000, 1)], vatRateBps: 2000, coupon: { bps, category: null } }),
    ).toThrow(/coupon/i);
  });

  it.each([
    ['a negative price', line(-1, 1)],
    ['a fractional price', line(10.5, 1)],
    ['a price beyond safe integers', line(Number.MAX_SAFE_INTEGER + 1, 1)],
    ['quantity 0', line(1000, 0)],
    ['a fractional quantity', line(1000, 1.5)],
  ])('rejects a line with %s', (_name, bad) => {
    expect(() => priceOrder({ lines: [line(1000, 1), bad], vatRateBps: 2000 })).toThrow(/line/i);
  });

  it('reports whether the coupon matched any line', () => {
    const r = priceOrder({
      lines: [line(1000, 1, 'electronics')],
      vatRateBps: 2000,
      coupon: { bps: 2000, category: 'furniture' },
    });
    expect(r.couponApplied).toBe(false);
  });
});
