import type { ErrorCode } from '@fena/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, api, hasCode } from '../api/client';
import { queryKeys, useProducts } from '../api/hooks';
import type { Customer, OrderRequest, PlaceOrderRequest } from '../api/types';
import { Basket } from '../components/Basket';
import { CouponPicker } from '../components/CouponPicker';
import { ErrorBlock, InlineError } from '../components/ErrorBlock';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { RequireCustomer } from '../components/RequireCustomer';
import { useBasket } from '../hooks/useBasket';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useEmptiedFocus } from '../hooks/useEmptiedFocus';
import { usePageHeadingFocus } from '../hooks/usePageHeadingFocus';
import {
  MAX_ORDER_KEYS,
  type OrderKeyEntry,
  forgetOrderKeys,
  loadOrderKeys,
  saveOrderKeys,
} from '../lib/orderKeys';

const QUOTE_DEBOUNCE_MS = 300;

export function CheckoutPage() {
  return <RequireCustomer>{(customer) => <Checkout customer={customer} />}</RequireCustomer>;
}

/**
 * Two requests are "the same order" when email, products with quantities and
 * coupon are equal. Items are sorted because their order does not matter; the
 * server compares requests the same way (hashOrderInput in the API).
 */
function fingerprint(request: OrderRequest): string {
  const items = request.items
    .map((item): [string, number] => [item.productId, item.quantity])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([request.email, items, request.couponCode]);
}

type ErrorPlace = 'basket' | 'coupon' | 'submit';
const BASKET_ERROR_CODES: ErrorCode[] = [
  'OUT_OF_STOCK',
  'PRODUCT_NOT_FOUND',
  'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
];

/** Where on the page an error belongs: next to what caused it. */
function placeOf(error: unknown): ErrorPlace {
  if (!(error instanceof ApiError)) return 'submit';
  if (error.code.startsWith('COUPON_')) return 'coupon';
  if (BASKET_ERROR_CODES.some((code) => code === error.code)) return 'basket';
  return 'submit';
}

/** "Only 1 available" per product, from the details of an OUT_OF_STOCK error. */
function stockMessages(error: unknown): Record<string, string> {
  if (!hasCode(error, 'OUT_OF_STOCK')) return {};
  const items = (error.details as { items?: unknown } | undefined)?.items;
  if (!Array.isArray(items)) return {};
  const messages: Record<string, string> = {};
  for (const item of items as { productId?: unknown; available?: unknown }[]) {
    if (typeof item.productId === 'string' && typeof item.available === 'number') {
      messages[item.productId] =
        item.available > 0 ? `Only ${item.available} available` : 'Out of stock';
    }
  }
  return messages;
}

function Checkout({ customer }: { customer: Customer }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const products = useProducts(customer.email);
  const basket = useBasket(customer.email);
  const [couponCode, setCouponCode] = useState<string | null>(null);
  const heading = usePageHeadingFocus();
  const emptied = useEmptiedFocus();
  const blockedReasonId = useId();

  // What would be ordered right now.
  const request = useMemo<OrderRequest>(
    () => ({ email: customer.email, items: basket.items, couponCode }),
    [customer.email, basket.items, couponCode],
  );
  // The same, once it has been unchanged for 300 ms: this is what gets quoted.
  const quotedRequest = useDebouncedValue(request, QUOTE_DEBOUNCE_MS);

  /**
   * The price comes from the server for every change. The request is part of
   * the query key, so each basket/coupon combination has its own cache entry:
   * a slow answer for an older basket lands in ITS entry and can never replace
   * the price shown for the current one. The abort signal also cancels the
   * request that is no longer needed.
   */
  const quote = useQuery({
    queryKey: queryKeys.quote(quotedRequest),
    queryFn: ({ signal }) => api.quote(quotedRequest, signal),
    enabled: quotedRequest.items.length > 0,
    // Keep the previous price on screen (dimmed) while the new one loads.
    placeholderData: keepPreviousData,
  });

  /**
   * IDEMPOTENCY KEY RULE: one key per distinct order request, for as long as
   * that request can still be waiting for its answer.
   * - Same basket and coupon submitted again (double click, network error,
   *   503, lost response): the SAME key, so the server returns the order it
   *   already created instead of creating a second one.
   * - Basket or coupon changed: a NEW key. It is a different order, and the
   *   server rejects an old key that arrives with a different body
   *   (409 IDEMPOTENCY_KEY_REUSED).
   *
   * The keys are kept in sessionStorage next to the basket, not only in
   * memory: the basket survives a reload, so its key must too. Otherwise
   * "order created, answer lost, reload, Place order" would send the same
   * basket under a new key and create a second order.
   *
   * A short list (not a single value) so that changing the basket and changing
   * it back still finds the key of the first attempt. The ref is the working
   * copy, so the rule still holds on this page when storage is unavailable.
   */
  const keys = useRef<OrderKeyEntry[] | null>(null);
  const keyFor = (orderRequest: OrderRequest): string => {
    keys.current ??= loadOrderKeys(customer.email);
    const id = fingerprint(orderRequest);
    const existing = keys.current.find(([known]) => known === id);
    if (existing) return existing[1];
    const created = crypto.randomUUID();
    keys.current = [...keys.current, [id, created] satisfies OrderKeyEntry].slice(-MAX_ORDER_KEYS);
    saveOrderKeys(customer.email, keys.current);
    return created;
  };

  /** True from a submit until its answer: see `submit`. */
  const submitting = useRef(false);
  // The key follows the basket, not the total: a retry of an order whose
  // answer was lost must find that order, even if the price changed since.
  const place = useMutation({
    mutationFn: (orderRequest: PlaceOrderRequest) =>
      api.createOrder(orderRequest, keyFor(orderRequest)),
    onSuccess: (order) => {
      queryClient.setQueryData(queryKeys.order(order.id), order);
      basket.clear();
      // The order exists and the basket is spent: the next checkout is a new
      // order and must start with new keys.
      forgetOrderKeys(customer.email);
      // `replace`: Back from the order must not return to a spent checkout.
      navigate(`/orders/${order.id}`, { replace: true });
    },
    // Success or failure, stock and coupon state may have changed on the server.
    onSettled: () => {
      submitting.current = false;
      void queryClient.invalidateQueries({ queryKey: queryKeys.products(customer.email) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.customer(customer.email) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.ordersOf(customer.email) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allQuotes() });
    },
  });

  if (basket.items.length === 0 && !place.isSuccess) {
    return (
      <div className="empty">
        <h1 ref={emptied.ref} tabIndex={-1}>
          Your basket is empty
        </h1>
        <p>Add a product before checking out.</p>
        <Link className="button button-primary" to="/">
          Go to the shop
        </Link>
      </div>
    );
  }

  // The price on screen belongs to the current basket only when the debounce
  // has caught up and that quote has arrived. Until then: no ordering.
  const quoteIsCurrent =
    quotedRequest === request && quote.isSuccess && !quote.isPlaceholderData && !quote.isFetching;
  const canPlace = quoteIsCurrent && !place.isPending;

  // An error of the last submit is shown only while the basket is still the
  // one that failed; once it changes, the error no longer describes the page.
  const placeError =
    place.isError && fingerprint(place.variables) === fingerprint(request) ? place.error : null;
  const quoteError = quotedRequest === request && quote.isError ? quote.error : null;
  // In v5 a failed REFRESH keeps the last quote (`data`) next to the error.
  // That price stays on screen, labelled as possibly old; ordering stays
  // blocked (`quoteIsCurrent` needs `isSuccess`) until a refresh succeeds.
  const quoteIsOutdated = quoteError !== null && quote.data !== undefined;
  const error = placeError ?? quoteError;
  const errorPlace = error ? placeOf(error) : null;

  // A disabled button gives no reason by itself. The same facts are visible on
  // the page ("Updating price…", the error); this sentence ties them to the
  // button for a screen reader via aria-describedby.
  const blockedReason = canPlace
    ? null
    : place.isPending
      ? 'Your order is being placed.'
      : quoteError
        ? 'The price could not be confirmed. Try again or change the basket.'
        : 'The price is being updated.';

  const submit = () => {
    // The disabled button stops a second click only after React has rendered
    // "pending", which is not immediate. `submitting` closes that gap, so a
    // double click sends ONE request. (Had two got through, they would carry
    // the same key and still create one order; this just avoids the noise.)
    if (!canPlace || submitting.current) return;
    submitting.current = true;
    // The total on screen: the server refuses (PRICE_CHANGED) rather than
    // charge another amount; `onSettled` then asks for a new quote.
    place.mutate({ ...request, expectedTotalMinor: quote.data.totalMinor });
  };

  return (
    <>
      <div className="page-header">
        <h1 ref={heading} tabIndex={-1}>
          Checkout
        </h1>
        <Link to="/">Back to the shop</Link>
      </div>

      <div className="checkout">
        <div className="stack">
          <section className="card" aria-labelledby="checkout-basket">
            <h2 id="checkout-basket">Basket</h2>
            {products.isError ? (
              <ErrorBlock error={products.error} onRetry={() => void products.refetch()} />
            ) : products.isPending ? (
              <p className="loading">Loading your basket…</p>
            ) : (
              <Basket
                items={basket.items}
                products={products.data.products}
                currency={customer.orderCurrency}
                onQuantityChange={basket.setQuantity}
                pricedLines={quoteIsCurrent ? quote.data.lines : []}
                lineErrors={stockMessages(error)}
                onEmptied={emptied.onEmptied}
              />
            )}
            {errorPlace === 'basket' && <InlineError error={error} />}
          </section>

          <section className="card" aria-labelledby="checkout-coupon">
            <h2 id="checkout-coupon">Coupon</h2>
            <CouponPicker
              coupons={customer.coupons}
              selected={couponCode}
              onSelect={setCouponCode}
            />
            {errorPlace === 'coupon' && <InlineError error={error} />}
          </section>
        </div>

        <section className="card checkout-summary" aria-labelledby="checkout-summary">
          <h2 id="checkout-summary">Summary</h2>
          <PriceBreakdown
            summary={quote.data}
            updating={!quoteIsCurrent && !quoteError}
            outdated={quoteIsOutdated}
          />
          {errorPlace === 'submit' && <InlineError error={error} />}
          {quoteError && (
            // Automatic retries are over (or the error was final): without this
            // button the only way forward would be to change the basket.
            <button
              type="button"
              className="button button-secondary button-block"
              disabled={quote.isFetching}
              onClick={() => void quote.refetch()}
            >
              Try again
            </button>
          )}
          <button
            type="button"
            className="button button-primary button-block"
            disabled={!canPlace}
            aria-describedby={blockedReason ? blockedReasonId : undefined}
            onClick={submit}
          >
            {place.isPending ? 'Placing order…' : 'Place order'}
          </button>
          {blockedReason && (
            <span id={blockedReasonId} className="visually-hidden">
              {blockedReason}
            </span>
          )}
          <p className="muted small">
            Your items are held while the order waits for payment. The order page shows the time
            left.
          </p>
        </section>
      </div>
    </>
  );
}
