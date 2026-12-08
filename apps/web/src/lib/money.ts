import type { Currency } from '@fena/shared';

/**
 * FORMATTING ONLY. The browser never adds, multiplies or rounds money: every
 * amount it shows was calculated by the server (quote or order) as an integer
 * number of minor units (pence, cents).
 */

// One formatter per currency; en-GB so pounds and euros read the same way for
// every reviewer, whatever the browser locale is.
const formatters: Record<Currency, Intl.NumberFormat> = {
  GBP: new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }),
  EUR: new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'EUR' }),
};

/** GBP and EUR both have two decimals, so major = minor / 100. */
const MINOR_PER_MAJOR = 100;

/** `1234, 'GBP'` → `£12.34`. */
export function formatMoney(minor: number, currency: Currency): string {
  return formatters[currency].format(minor / MINOR_PER_MAJOR);
}

/** A VAT rate in basis points as text: `2000` → `20%`, `1350` → `13.5%`. */
export function formatVatRate(bps: number): string {
  return formatPercent(bps / 100);
}

/** A percentage as the API sends it: `20` → `20%`, `5.5` → `5.5%`. */
export function formatPercent(percentage: number): string {
  return `${percentage}%`;
}
