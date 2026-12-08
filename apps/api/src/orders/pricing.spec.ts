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

  it('pins half up on an exact tie', () => {
    // 1245 * 10% = 124.5 -> 125 (half down or banker's rounding would give 124).
    const r = priceOrder({
      lines: [line(1245, 1)],
      vatRateBps: 2000,
      coupon: { bps: 1000, category: null },
    });
    expect(r.lines[0]).toMatchObject({ discountMinor: 125, netMinor: 1120, vatMinor: 224 });
  });

  it('prices a three-line order at 23% VAT with a 12.5% coupon', () => {
    const r = priceOrder({
      lines: [line(333, 3), line(1999, 7), line(1, 1)],
      vatRateBps: 2300,
      coupon: { bps: 1250, category: null },
    });

    // 333 x 3 = 999; 12.5% = 124.875 -> 125; net 874; VAT 23% = 201.02 -> 201.
    expect(r.lines[0]).toMatchObject({
      subtotalMinor: 999,
      discountMinor: 125,
      netMinor: 874,
      vatMinor: 201,
      totalMinor: 1075,
    });
    // 1999 x 7 = 13993; 12.5% = 1749.125 -> 1749; net 12244; VAT 23% = 2816.12 -> 2816.
    expect(r.lines[1]).toMatchObject({
      subtotalMinor: 13993,
      discountMinor: 1749,
      netMinor: 12244,
      vatMinor: 2816,
      totalMinor: 15060,
    });
    // 1; 12.5% = 0.125 -> 0; net 1; VAT 23% = 0.23 -> 0.
    expect(r.lines[2]).toMatchObject({
      subtotalMinor: 1,
      discountMinor: 0,
      netMinor: 1,
      vatMinor: 0,
      totalMinor: 1,
    });
    // Sums of the lines: 999 + 13993 + 1; 125 + 1749 + 0; 201 + 2816 + 0; 1075 + 15060 + 1.
    expect(r).toMatchObject({
      subtotalMinor: 14993,
      discountMinor: 1874,
      vatMinor: 3017,
      totalMinor: 16136,
    });
    expect(r.totalMinor).toBe(r.subtotalMinor - r.discountMinor + r.vatMinor);
  });

  it('rounds VAT per line, not on the order total', () => {
    // Each line: net 2, VAT 23% = 0.46 -> 0. On the order total it would be 6 x 23% = 1.38 -> 1.
    const r = priceOrder({ lines: [line(2, 1), line(2, 1), line(2, 1)], vatRateBps: 2300 });

    expect(r.lines.map((l) => l.vatMinor)).toEqual([0, 0, 0]);
    expect(r).toMatchObject({ subtotalMinor: 6, vatMinor: 0, totalMinor: 6 });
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
