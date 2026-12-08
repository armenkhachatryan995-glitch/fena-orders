import type { Coupon, CouponUnusableReason } from '../api/types';
import { describeDiscount } from '../lib/labels';

interface Props {
  coupons: Coupon[];
  /** The chosen coupon code, or null for "no coupon". */
  selected: string | null;
  onSelect: (code: string | null) => void;
}

const REASONS: Record<CouponUnusableReason, string> = {
  expired: 'Expired',
  used: 'Already used',
  reserved: 'Held by an order that is waiting for payment',
};

/**
 * The customer's coupons as radio buttons: one coupon per order at most.
 * Whether a coupon is usable is the server's verdict (`usable`, `reason`).
 */
export function CouponPicker({ coupons, selected, onSelect }: Props) {
  if (coupons.length === 0) {
    return <p className="muted">You have no coupons.</p>;
  }

  return (
    <fieldset className="choices">
      <legend className="visually-hidden">Coupon</legend>
      <label className="choice">
        <input
          type="radio"
          name="coupon"
          checked={selected === null}
          onChange={() => onSelect(null)}
        />
        <span>No coupon</span>
      </label>
      {coupons.map((coupon) => (
        <label key={coupon.code} className={coupon.usable ? 'choice' : 'choice choice-disabled'}>
          <input
            type="radio"
            name="coupon"
            checked={selected === coupon.code}
            disabled={!coupon.usable}
            onChange={() => onSelect(coupon.code)}
          />
          <span>
            <strong>{coupon.code}</strong> <span className="muted">{describeDiscount(coupon)}</span>
            {coupon.reason && <span className="choice-reason">{REASONS[coupon.reason]}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
