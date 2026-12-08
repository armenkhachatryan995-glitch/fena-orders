import { describe, expect, it } from 'vitest';
import { formatMoney, formatPercent, formatVatRate } from './money';

describe('formatMoney', () => {
  it('formats pounds from pence', () => {
    expect(formatMoney(1234, 'GBP')).toBe('£12.34');
  });

  it('formats euros and keeps leading zeros of the minor part', () => {
    expect(formatMoney(5, 'EUR')).toBe('€0.05');
  });

  it('groups thousands and shows zero', () => {
    expect(formatMoney(123456789, 'GBP')).toBe('£1,234,567.89');
    expect(formatMoney(0, 'EUR')).toBe('€0.00');
  });

  it('formats a negative amount with a minus sign', () => {
    expect(formatMoney(-6980, 'GBP')).toBe('-£69.80');
  });
});

describe('formatVatRate', () => {
  it('turns basis points into a percentage', () => {
    expect(formatVatRate(2000)).toBe('20%');
    expect(formatVatRate(2300)).toBe('23%');
    expect(formatVatRate(1350)).toBe('13.5%');
  });
});

describe('formatPercent', () => {
  it('keeps decimals only when there are any', () => {
    expect(formatPercent(20)).toBe('20%');
    expect(formatPercent(5.5)).toBe('5.5%');
  });
});
