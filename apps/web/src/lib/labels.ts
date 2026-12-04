import type { Category, Country, OrderStatus, PaymentStatus } from '@fena/shared';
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

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

interface StatusLabel {
  text: string;
  tone: Tone;
}

export const ORDER_STATUS: Record<OrderStatus, StatusLabel> = {
  open: { text: 'Open', tone: 'info' },
  confirmed: { text: 'Confirmed', tone: 'success' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
};

export const PAYMENT_STATUS: Record<PaymentStatus, StatusLabel> = {
  pending: { text: 'Awaiting payment', tone: 'warning' },
  paid: { text: 'Paid', tone: 'success' },
  expired: { text: 'Expired', tone: 'neutral' },
  refund_pending: { text: 'Refund in progress', tone: 'warning' },
  refunded: { text: 'Refunded', tone: 'neutral' },
};

export const EMAIL_STATUS: Record<'pending' | 'sent' | 'failed', StatusLabel> = {
  pending: { text: 'Sending', tone: 'warning' },
  sent: { text: 'Sent', tone: 'success' },
  failed: { text: 'Not sent', tone: 'danger' },
};
