import type { Currency } from '@fena/shared';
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
}: Props) {
  return (
    <ul className="lines">
      {items.map((item) => {
        const product = products.find((candidate) => candidate.id === item.productId);
        const priced = pricedLines?.find((line) => line.productId === item.productId);
        const name = product?.name ?? item.productId;
        const error = lineErrors[item.productId];

        return (
          <li key={item.productId} className="line">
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
                onChange={(quantity) => onQuantityChange(item.productId, quantity)}
              />
              <button
                type="button"
                className="button button-quiet"
                aria-label={`Remove ${name} from basket`}
                onClick={() => onQuantityChange(item.productId, 0)}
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
