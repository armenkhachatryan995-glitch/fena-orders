import type { Currency } from '@fena/shared';
import { useEffect, useId, useRef } from 'react';
import type { Product } from '../api/types';
import { formatMoney } from '../lib/money';
import { availabilityText, maxQuantity } from '../lib/products';
import { QuantityStepper } from './QuantityStepper';

interface Props {
  product: Product;
  currency: Currency;
  /** How many of this product are in the basket. */
  quantity: number;
  onQuantityChange: (quantity: number) => void;
}

export function ProductCard({ product, currency, quantity, onQuantityChange }: Props) {
  const availability = availabilityText(product, currency);
  const availabilityId = useId();

  /**
   * "Add" and the stepper replace each other, so the button that was pressed
   * disappears and focus would fall to <body>. After such a swap focus goes
   * to the last enabled button of the slot: "Add" again, or "+" (or "−" when
   * the stock allows no more). Only after a press in THIS card: a change made
   * from the basket must not pull focus over here.
   */
  const slot = useRef<HTMLDivElement>(null);
  const swapped = useRef(false);
  useEffect(() => {
    if (!swapped.current) return;
    swapped.current = false;
    const buttons = slot.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    buttons?.[buttons.length - 1]?.focus();
  }, [quantity]);

  const change = (next: number) => {
    if ((quantity === 0) !== (next === 0)) swapped.current = true;
    onQuantityChange(next);
  };

  return (
    <li className="card product">
      <div className="product-body">
        <p className="product-category">{product.category ?? 'general'}</p>
        <h2 className="product-name">{product.name}</h2>
        <p className="muted">{product.shortDescription}</p>
      </div>
      <p
        id={availabilityId}
        className={product.orderable ? 'muted small' : 'small product-unavailable'}
      >
        {availability}
      </p>
      <div className="product-footer" ref={slot}>
        <div>
          {product.priceMinor !== null && (
            <>
              <p className="product-price numeric">{formatMoney(product.priceMinor, currency)}</p>
              <p className="muted small">excl. VAT</p>
            </>
          )}
        </div>
        {/* Both states of this slot are 44px high, so adding does not move the page. */}
        {!product.orderable ? (
          // The reason ("Out of stock", "Not sold in EUR") is the line above;
          // linking it tells a screen reader why the button is disabled.
          <button
            type="button"
            className="button button-secondary"
            disabled
            aria-describedby={availabilityId}
          >
            Unavailable
          </button>
        ) : quantity === 0 ? (
          <button
            type="button"
            className="button button-primary"
            aria-label={`Add ${product.name} to basket`}
            onClick={() => change(1)}
          >
            Add
          </button>
        ) : (
          <QuantityStepper
            productName={product.name}
            quantity={quantity}
            max={maxQuantity(product)}
            onChange={change}
          />
        )}
      </div>
    </li>
  );
}
