import type { Currency } from '@fena/shared';
import { useEffect, useRef } from 'react';
import type { BasketItem, PricedLine, Product } from '../api/types';
import { formatMoney } from '../lib/money';
import { maxQuantity } from '../lib/products';
import { MAX_QUANTITY } from '../hooks/useBasket';
import { QuantityStepper } from './QuantityStepper';

interface Props {
  items: BasketItem[];
  /** For names, unit prices and stock limits. */
  products: Product[];
  currency: Currency;
  onQuantityChange: (productId: string, quantity: number) => void;
  /** Lines of the server's quote. Without them no line amount is shown. */
  pricedLines?: PricedLine[];
  /** A message per product, for example "Only 1 available". */
  lineErrors?: Record<string, string>;
  /** The last line was removed from here: the page decides where focus goes (see useEmptiedFocus). */
  onEmptied?: () => void;
}

/**
 * The basket lines with quantity steppers. It multiplies nothing: the unit
 * price is the product's, and a line amount appears only when the server's
 * quote supplies it.
 */
export function Basket({
  items,
  products,
  currency,
  onQuantityChange,
  pricedLines,
  lineErrors = {},
  onEmptied,
}: Props) {
  /**
   * Removing a line removes the button that had focus, and the browser then
   * drops focus to <body>: a keyboard user would start again from the top of
   * the page. Instead focus moves to the line that takes the removed one's
   * place (the next line, or the previous one for the last line). The line
   * itself, not one of its buttons: a second Enter must not change anything.
   */
  const list = useRef<HTMLUListElement>(null);
  const lineToFocus = useRef<number | null>(null);
  useEffect(() => {
    if (lineToFocus.current === null) return;
    const line = list.current?.children[lineToFocus.current];
    if (line instanceof HTMLElement) line.focus();
    lineToFocus.current = null;
  }, [items]);

  const change = (productId: string, quantity: number) => {
    if (quantity === 0) {
      const index = items.findIndex((item) => item.productId === productId);
      if (items.length > 1) lineToFocus.current = Math.min(index, items.length - 2);
      else onEmptied?.();
    }
    onQuantityChange(productId, quantity);
  };

  return (
    <ul className="lines" ref={list}>
      {items.map((item) => {
        const product = products.find((candidate) => candidate.id === item.productId);
        const priced = pricedLines?.find((line) => line.productId === item.productId);
        const name = product?.name ?? item.productId;
        const error = lineErrors[item.productId];

        return (
          <li key={item.productId} className="line" tabIndex={-1}>
            <div className="line-main">
              <p className="line-name">{name}</p>
              <p className="muted small numeric">
                {product?.priceMinor != null
                  ? `${formatMoney(product.priceMinor, currency)} each, excl. VAT`
                  : 'Not available'}
              </p>
              {error && (
                <p className="inline-error" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="line-controls">
              <QuantityStepper
                productName={name}
                quantity={item.quantity}
                max={product ? maxQuantity(product) : MAX_QUANTITY}
                onChange={(quantity) => change(item.productId, quantity)}
              />
              <button
                type="button"
                className="button button-quiet"
                aria-label={`Remove ${name} from basket`}
                onClick={() => change(item.productId, 0)}
              >
                Remove
              </button>
            </div>
            {pricedLines && (
              <p className="line-amount numeric">
                {priced ? formatMoney(priced.subtotalMinor, currency) : '—'}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
