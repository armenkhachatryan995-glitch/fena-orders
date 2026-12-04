import type { Currency } from '@fena/shared';

/** Everything the confirmation shows. Amounts are integer minor units. */
export interface OrderConfirmationInput {
  id: string;
  customerName: string;
  currency: Currency;
  /** VAT rate in basis points (2000 = 20%). */
  vatRateBps: number;
  couponCode: string | null;
  lines: { productName: string; quantity: number; totalMinor: number }[];
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/**
 * The first block of the order id, upper case: short enough for a subject line
 * and for reading out on the phone. The full id is in the body.
 */
export function orderReference(orderId: string): string {
  return orderId.slice(0, 8).toUpperCase();
}

/**
 * Minor units to "£12.34" / "€12.34". The amount stays an integer everywhere
 * else; dividing by 100 here is only for display, and `Intl.NumberFormat`
 * prints exactly two decimals. One locale for both currencies keeps the
 * layout of the email the same for every customer.
 */
function formatMoney(amountMinor: number, currency: Currency): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amountMinor / 100);
}

/** Every value that comes from data goes through this before it enters the HTML. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The order confirmation as subject, plain text and HTML. A pure function of
 * the order: no clock, no database, so it is tested without either. The text
 * and HTML versions are built from the same rows and cannot drift apart.
 */
export function renderOrderConfirmation(order: OrderConfirmationInput): RenderedEmail {
  const money = (amountMinor: number) => formatMoney(amountMinor, order.currency);
  const reference = orderReference(order.id);

  const lines = order.lines.map((line) => ({
    label: `${line.quantity} x ${line.productName}`,
    amount: money(line.totalMinor),
  }));
  // Line totals include VAT and the discount, so they add up to the total.
  const summary = [
    { label: 'Subtotal', amount: money(order.subtotalMinor) },
    ...(order.discountMinor > 0
      ? [
          {
            label: order.couponCode ? `Discount (${order.couponCode})` : 'Discount',
            amount: `-${money(order.discountMinor)}`,
          },
        ]
      : []),
    { label: `VAT (${order.vatRateBps / 100}%)`, amount: money(order.vatMinor) },
    { label: 'Total', amount: money(order.totalMinor) },
  ];

  const greeting = `Hi ${order.customerName},`;
  const intro = `Thank you, we have received your payment. Your order ${reference} is confirmed.`;
  const idLine = `Order id: ${order.id}`;
  const linesNote = 'Line totals include VAT and any discount.';

  const text = [
    greeting,
    '',
    intro,
    idLine,
    '',
    ...lines.map(({ label, amount }) => `${label}: ${amount}`),
    linesNote,
    '',
    ...summary.map(({ label, amount }) => `${label}: ${amount}`),
    '',
  ].join('\n');

  const row = ({ label, amount }: { label: string; amount: string }) =>
    `<tr><td>${escapeHtml(label)}</td><td align="right">${escapeHtml(amount)}</td></tr>`;
  const html = [
    '<!doctype html>',
    '<html><body>',
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(intro)}</p>`,
    `<p>${escapeHtml(idLine)}</p>`,
    `<table cellpadding="4">${lines.map(row).join('')}</table>`,
    `<p>${escapeHtml(linesNote)}</p>`,
    `<table cellpadding="4">${summary.map(row).join('')}</table>`,
    '</body></html>',
  ].join('\n');

  return { subject: `Your order ${reference} is confirmed`, text, html };
}
