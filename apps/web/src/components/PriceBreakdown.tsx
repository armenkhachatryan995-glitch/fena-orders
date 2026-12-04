import type { PriceSummary } from '../api/types';
import { describeDiscount } from '../lib/labels';
import { formatMoney, formatVatRate } from '../lib/money';

interface Props {
  /** A quote or an order. `undefined` while there is no price to show yet. */
  summary: PriceSummary | undefined;
  /** True while a newer price is on its way: the shown one is dimmed. */
  updating?: boolean;
}

/** No price yet: a dash, never "£0.00", which would read as a real amount. */
const PLACEHOLDER = '—';

/**
 * Prints the server's price breakdown. It does no arithmetic at all: each row
 * is one field of the quote or order, formatted.
 */
export function PriceBreakdown({ summary, updating = false }: Props) {
  const money = (minor: number | undefined) =>
    summary === undefined || minor === undefined
      ? PLACEHOLDER
      : formatMoney(minor, summary.currency);

  return (
    <dl className={updating ? 'breakdown breakdown-updating' : 'breakdown'} aria-busy={updating}>
      <div className="breakdown-row">
        <dt>Subtotal (excl. VAT)</dt>
        <dd className="numeric">{money(summary?.subtotalMinor)}</dd>
      </div>
      {summary?.coupon && (
        <div className="breakdown-row">
          <dt>
            Discount{' '}
            <span className="muted">
              ({summary.coupon.code}, {describeDiscount(summary.coupon)})
            </span>
          </dt>
          {/* The minus sign is presentation; the amount itself is the server's. */}
          <dd className="numeric">-{money(summary.discountMinor)}</dd>
        </div>
      )}
      <div className="breakdown-row">
        <dt>VAT{summary && ` (${formatVatRate(summary.vatRateBps)})`}</dt>
        <dd className="numeric">{money(summary?.vatMinor)}</dd>
      </div>
      <div className="breakdown-row breakdown-total">
        <dt>Total</dt>
        <dd className="numeric">{money(summary?.totalMinor)}</dd>
      </div>
    </dl>
  );
}
