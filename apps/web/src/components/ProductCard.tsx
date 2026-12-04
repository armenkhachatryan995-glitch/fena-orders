import type { Currency } from '@fena/shared';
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

  return (
    <li className="card product">
      <div className="product-body">
        <p className="product-category">{product.category ?? 'general'}</p>
        <h2 className="product-name">{product.name}</h2>
        <p className="muted">{product.shortDescription}</p>
      </div>
      <div className="product-footer">
        <div>
          {product.priceMinor !== null && (
            <p className="product-price numeric">
              {formatMoney(product.priceMinor, currency)}{' '}
              <span className="muted small">excl. VAT</span>
            </p>
          )}
          <p className={product.orderable ? 'muted small' : 'small product-unavailable'}>
            {availability}
          </p>
        </div>
        {/* Both states of this slot are 44px high, so adding does not move the page. */}
        {!product.orderable ? (
          <button type="button" className="button button-secondary" disabled>
            Unavailable
          </button>
        ) : quantity === 0 ? (
          <button
            type="button"
            className="button button-primary"
            aria-label={`Add ${product.name} to basket`}
            onClick={() => onQuantityChange(1)}
          >
            Add
          </button>
        ) : (
          <QuantityStepper
            productName={product.name}
            quantity={quantity}
            max={maxQuantity(product)}
            onChange={onQuantityChange}
          />
        )}
      </div>
    </li>
  );
}
