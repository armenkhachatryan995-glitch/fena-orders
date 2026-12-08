import { Link } from 'react-router-dom';
import { useProducts } from '../api/hooks';
import type { Customer } from '../api/types';
import { Basket } from '../components/Basket';
import { ErrorBlock } from '../components/ErrorBlock';
import { ProductCard } from '../components/ProductCard';
import { RequireCustomer } from '../components/RequireCustomer';
import { useBasket } from '../hooks/useBasket';
import { useEmptiedFocus } from '../hooks/useEmptiedFocus';
import { usePageHeadingFocus } from '../hooks/usePageHeadingFocus';
import { COUNTRY_NAMES } from '../lib/labels';
import { formatVatRate } from '../lib/money';

export function ShopPage() {
  return <RequireCustomer>{(customer) => <Shop customer={customer} />}</RequireCustomer>;
}

function Shop({ customer }: { customer: Customer }) {
  const products = useProducts(customer.email);
  const basket = useBasket(customer.email);
  const heading = usePageHeadingFocus();
  const emptied = useEmptiedFocus();

  return (
    <>
      <div className="page-header">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            Shop
          </h1>
          <p>
            Hello {customer.name}. Delivery to {COUNTRY_NAMES[customer.deliveryCountry]}, prices in{' '}
            {customer.orderCurrency}, VAT {formatVatRate(customer.vatRateBps)} added at checkout.
          </p>
        </div>
      </div>

      {products.isPending && <p className="loading">Loading products…</p>}
      {products.isError && (
        <ErrorBlock error={products.error} onRetry={() => void products.refetch()} />
      )}
      {products.isSuccess && (
        <div className="shop">
          <ul className="product-grid" aria-label="Products">
            {products.data.products.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                currency={products.data.currency}
                quantity={basket.quantityOf(product.id)}
                onQuantityChange={(quantity) => basket.setQuantity(product.id, quantity)}
              />
            ))}
          </ul>

          <aside className="card shop-basket" aria-labelledby="basket-heading">
            <h2 id="basket-heading">Basket</h2>
            {basket.items.length === 0 ? (
              <p className="muted" ref={emptied.ref} tabIndex={-1}>
                Your basket is empty. Add a product to start an order.
              </p>
            ) : (
              <div className="stack">
                <Basket
                  items={basket.items}
                  products={products.data.products}
                  currency={products.data.currency}
                  onQuantityChange={basket.setQuantity}
                  onEmptied={emptied.onEmptied}
                />
                <p className="muted small">Discount, VAT and the total are shown at checkout.</p>
                <Link className="button button-primary button-block" to="/checkout">
                  Go to checkout
                </Link>
              </div>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
