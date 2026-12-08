import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../api/hooks';
import type { BasketItem } from '../api/types';
import { SessionProvider } from '../lib/session';
import {
  type RecordedCall,
  deferredResponse,
  errorResponse,
  jsonResponse,
  returnToTab,
  stubFetch,
} from '../test/fetch';
import { ALICE, PRODUCTS, order, quoteWithTotal } from '../test/fixtures';
import { CheckoutPage } from './CheckoutPage';

afterEach(() => vi.unstubAllGlobals());

const BASKET_KEY = `fena.basket.${ALICE.email}`;
const ORDER_KEYS_KEY = `fena.orderKeys.${ALICE.email}`;

function OrderPageStub() {
  return <h1>Order page {useParams().id}</h1>;
}

/**
 * Opens /checkout as Alice with this basket already in the session. Without a
 * basket the session is left as it is: that is a reload of the page (new
 * component, new query cache, same sessionStorage).
 */
function renderCheckout(basket?: BasketItem[]) {
  window.sessionStorage.setItem('fena.email', JSON.stringify(ALICE.email));
  if (basket) window.sessionStorage.setItem(BASKET_KEY, JSON.stringify(basket));
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <SessionProvider>
        <MemoryRouter
          initialEntries={['/checkout']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Routes>
            <Route path="/checkout" element={<CheckoutPage />} />
            <Route path="/orders/:id" element={<OrderPageStub />} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

type Handler = (call: RecordedCall) => Response | Promise<Response> | undefined;

/** The API for these tests: customer and products are fixed, the rest is scripted per test. */
function stubApi(scripted: Handler): RecordedCall[] {
  return stubFetch((call) => {
    const answer = scripted(call);
    if (answer) return answer;
    if (call.path.startsWith('/customers/lookup')) return jsonResponse(200, ALICE);
    if (call.path.startsWith('/products')) return jsonResponse(200, PRODUCTS);
    if (call.path === '/orders/quote') return jsonResponse(200, quoteWithTotal(2940));
    throw new Error(`Unexpected request: ${call.method} ${call.path}`);
  });
}

const isCreate = (call: RecordedCall) => call.method === 'POST' && call.path === '/orders';
const isQuote = (call: RecordedCall) => call.path === '/orders/quote';
const keyOf = (call: RecordedCall | undefined) => call?.headers.get('Idempotency-Key');

const LAMP: BasketItem[] = [{ productId: 'prod_desk_lamp', quantity: 2 }];

/** The button becomes enabled only once the quote for the current basket is on screen. */
async function placeOrderButton(): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: 'Place order' });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe('CheckoutPage', () => {
  it("shows the server's price and sends the basket and coupon it was quoted for", async () => {
    const calls = stubApi((call) =>
      // A total no arithmetic on the basket could produce: it can only come from the quote.
      isQuote(call) ? jsonResponse(200, quoteWithTotal(77777)) : undefined,
    );
    renderCheckout(LAMP);

    expect(await screen.findByText('£777.77')).toBeInTheDocument();
    expect(calls.find(isQuote)?.body).toEqual({
      email: ALICE.email,
      items: LAMP,
      couponCode: null,
    });
    // Quotes save nothing, so they carry no idempotency key.
    expect(calls.find(isQuote)?.headers.has('Idempotency-Key')).toBe(false);
  });

  it('asks for a new quote when a coupon is picked, and disables unusable coupons', async () => {
    const calls = stubApi(() => undefined);
    renderCheckout(LAMP);

    await userEvent.click(await screen.findByRole('radio', { name: /WELCOME10/ }));

    await waitFor(() =>
      expect(calls.filter(isQuote).at(-1)?.body).toMatchObject({ couponCode: 'WELCOME10' }),
    );
    expect(screen.getByRole('radio', { name: /OLD50/ })).toBeDisabled();
    expect(screen.getByText(/expired/i)).toBeInTheDocument();
  });

  it('retries a failed submit with the SAME idempotency key, then opens the order', async () => {
    let attempts = 0;
    const calls = stubApi((call) => {
      if (!isCreate(call)) return undefined;
      attempts += 1;
      return attempts === 1
        ? errorResponse(503, 'SERVICE_BUSY', 'The service is busy, please try again')
        : jsonResponse(201, order({ id: 'order-123' }));
    });
    renderCheckout(LAMP);

    await userEvent.click(await placeOrderButton());
    expect(await screen.findByText(/busy.*try again/i)).toBeInTheDocument();

    await userEvent.click(await placeOrderButton());
    expect(await screen.findByText('Order page order-123')).toBeInTheDocument();

    const creates = calls.filter(isCreate);
    expect(creates).toHaveLength(2);
    expect(keyOf(creates[0])).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(keyOf(creates[1])).toBe(keyOf(creates[0]));
    // The basket is spent: going back must not offer the same order again.
    expect(JSON.parse(window.sessionStorage.getItem(BASKET_KEY) ?? 'null')).toEqual([]);
  });

  it('shows OUT_OF_STOCK next to the basket, and uses a NEW key once the basket changes', async () => {
    let attempts = 0;
    const calls = stubApi((call) => {
      if (!isCreate(call)) return undefined;
      attempts += 1;
      return attempts === 1
        ? errorResponse(409, 'OUT_OF_STOCK', 'Not enough stock for Desk Lamp', {
            items: [{ productId: 'prod_desk_lamp', requested: 2, available: 1 }],
          })
        : jsonResponse(201, order({ id: 'order-456' }));
    });
    renderCheckout(LAMP);

    await userEvent.click(await placeOrderButton());

    expect(await screen.findByText('Not enough stock for Desk Lamp')).toBeInTheDocument();
    expect(screen.getByText('Only 1 available')).toBeInTheDocument();
    // Nothing was ordered: the basket is still there to be corrected.
    expect(screen.queryByText(/Order page/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Decrease quantity of Desk Lamp' }));
    await userEvent.click(await placeOrderButton());
    expect(await screen.findByText('Order page order-456')).toBeInTheDocument();

    const creates = calls.filter(isCreate);
    expect(creates[1]?.body).toMatchObject({
      items: [{ productId: 'prod_desk_lamp', quantity: 1 }],
    });
    expect(keyOf(creates[1])).toBeTruthy();
    expect(keyOf(creates[1])).not.toBe(keyOf(creates[0]));
  });

  it('sends the total on screen; on PRICE_CHANGED says so by the button and shows the new price', async () => {
    let quotes = 0;
    let creates = 0;
    const calls = stubApi((call) => {
      if (isQuote(call)) return jsonResponse(200, quoteWithTotal(++quotes === 1 ? 2940 : 3100));
      if (!isCreate(call)) return undefined;
      return ++creates === 1
        ? errorResponse(409, 'PRICE_CHANGED', 'The total of this order has changed', {
            expectedTotalMinor: 2940,
            totalMinor: 3100,
          })
        : jsonResponse(201, order({ id: 'order-789' }));
    });
    renderCheckout(LAMP);
    expect(await screen.findByText('£29.40')).toBeInTheDocument();

    await userEvent.click(await placeOrderButton());

    const summary = screen.getByRole('region', { name: 'Summary' });
    expect(
      await within(summary).findByText('The total of this order has changed'),
    ).toBeInTheDocument();
    // The quote is asked again, and the new price replaces the old one.
    expect(await within(summary).findByText('£31.00')).toBeInTheDocument();
    expect(calls.filter(isCreate)[0]?.body).toMatchObject({ expectedTotalMinor: 2940 });

    await userEvent.click(await placeOrderButton());
    expect(await screen.findByText('Order page order-789')).toBeInTheDocument();
    expect(calls.filter(isCreate)[1]?.body).toMatchObject({ expectedTotalMinor: 3100 });
  });

  it('sends one request for a double click', async () => {
    const answer = deferredResponse();
    const calls = stubApi((call) => (isCreate(call) ? answer.promise : undefined));
    renderCheckout(LAMP);

    const button = await placeOrderButton();
    // Two clicks with nothing in between: no await, so React has had no chance
    // to re-render and disable the button before the second one. (Two awaited
    // `userEvent.click`s would only prove that a disabled button ignores clicks.)
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    expect(await screen.findByRole('button', { name: /Placing order/ })).toBeDisabled();
    expect(calls.filter(isCreate)).toHaveLength(1);

    answer.resolve(jsonResponse(201, order({ id: 'order-789' })));
    expect(await screen.findByText('Order page order-789')).toBeInTheDocument();
    expect(calls.filter(isCreate)).toHaveLength(1);
  });

  it('never lets a slow, older quote overwrite a newer one', async () => {
    const pending: ((response: Response) => void)[] = [];
    const calls = stubApi((call) =>
      isQuote(call) ? new Promise<Response>((resolve) => pending.push(resolve)) : undefined,
    );
    renderCheckout(LAMP);

    // Quote 1 (quantity 2) is asked for and stays unanswered.
    await waitFor(() => expect(calls.filter(isQuote)).toHaveLength(1));
    // The basket changes: quote 2 (quantity 3) is asked for after the debounce.
    await userEvent.click(
      await screen.findByRole('button', { name: 'Increase quantity of Desk Lamp' }),
    );
    await waitFor(() => expect(calls.filter(isQuote)).toHaveLength(2));
    expect(calls.filter(isQuote)[1]?.body).toMatchObject({
      items: [{ productId: 'prod_desk_lamp', quantity: 3 }],
    });

    // The NEWER quote answers first...
    pending[1]?.(jsonResponse(200, quoteWithTotal(88200)));
    expect(await screen.findByText('£882.00')).toBeInTheDocument();
    // ...and the older one arrives late.
    pending[0]?.(jsonResponse(200, quoteWithTotal(11111)));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByText('£882.00')).toBeInTheDocument();
    expect(screen.queryByText('£111.11')).not.toBeInTheDocument();
  });

  it('asks for one quote after several quick changes (debounce)', async () => {
    const calls = stubApi(() => undefined);
    renderCheckout(LAMP);
    await placeOrderButton();
    const before = calls.filter(isQuote).length;

    const plus = screen.getByRole('button', { name: 'Increase quantity of Desk Lamp' });
    await userEvent.click(plus);
    await userEvent.click(plus);
    await userEvent.click(plus);
    await placeOrderButton();

    const after = calls.filter(isQuote).slice(before);
    expect(after).toHaveLength(1);
    expect(after[0]?.body).toMatchObject({ items: [{ productId: 'prod_desk_lamp', quantity: 5 }] });
  });

  it('links to the shop when the basket is empty and asks for no quote', async () => {
    const calls = stubApi(() => undefined);
    renderCheckout([]);

    expect(await screen.findByText(/basket is empty/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /shop/i })).toHaveAttribute('href', '/');
    expect(calls.filter(isQuote)).toHaveLength(0);
  });

  it('tells assistive technology why "Place order" is disabled', async () => {
    const second = deferredResponse();
    const calls = stubApi((call) =>
      isQuote(call) && calls.filter(isQuote).length > 1 ? second.promise : undefined,
    );
    renderCheckout(LAMP);
    const button = await placeOrderButton();
    expect(button).not.toHaveAccessibleDescription();

    await userEvent.click(screen.getByRole('button', { name: 'Increase quantity of Desk Lamp' }));

    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/price is being updated/i);
  });

  it('moves focus to the "basket is empty" heading when the last line is removed', async () => {
    stubApi(() => undefined);
    renderCheckout([{ productId: 'prod_desk_lamp', quantity: 1 }]);

    await userEvent.click(
      await screen.findByRole('button', { name: 'Decrease quantity of Desk Lamp' }),
    );

    expect(screen.getByRole('heading', { name: 'Your basket is empty' })).toHaveFocus();
  });

  describe('a price that is not confirmed for the current basket', () => {
    const serverError = () => errorResponse(500, 'INTERNAL_ERROR', 'Something went wrong');

    it('says "Updating price…" and blocks ordering until the new quote is on screen', async () => {
      const second = deferredResponse();
      const calls = stubApi((call) =>
        isQuote(call) && calls.filter(isQuote).length > 1 ? second.promise : undefined,
      );
      renderCheckout(LAMP);
      const button = await placeOrderButton();
      expect(screen.queryByText('Updating price…')).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Increase quantity of Desk Lamp' }));

      // Debouncing: no new quote has even been asked for yet.
      expect(calls.filter(isQuote)).toHaveLength(1);
      expect(button).toBeDisabled();
      expect(screen.getByText('Updating price…')).toBeInTheDocument();

      // Asked for, not answered: the old total is still there, marked as old.
      await waitFor(() => expect(calls.filter(isQuote)).toHaveLength(2));
      expect(screen.getByText('£29.40')).toBeInTheDocument();
      expect(button).toBeDisabled();
      expect(screen.getByText('Updating price…')).toBeInTheDocument();

      second.resolve(jsonResponse(200, quoteWithTotal(88200)));

      expect(await screen.findByText('£882.00')).toBeInTheDocument();
      await waitFor(() => expect(button).toBeEnabled());
      expect(screen.queryByText('Updating price…')).not.toBeInTheDocument();
    });

    it('offers "Try again" when the quote failed, and recovers', async () => {
      const calls = stubApi((call) =>
        isQuote(call) && calls.filter(isQuote).length === 1 ? serverError() : undefined,
      );
      renderCheckout(LAMP);

      await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));

      expect(await screen.findByText('£29.40')).toBeInTheDocument();
      await placeOrderButton();
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    });

    it('keeps the last price, marked as possibly old, when refreshing it fails', async () => {
      const calls = stubApi((call) =>
        isQuote(call) && calls.filter(isQuote).length === 2 ? serverError() : undefined,
      );
      renderCheckout(LAMP);
      const button = await placeOrderButton();

      returnToTab();

      expect(await screen.findByText(/may be out of date/)).toBeInTheDocument();
      expect(screen.getByText('£29.40')).toBeInTheDocument();
      // Not ordering against a price the server did not confirm.
      expect(button).toBeDisabled();

      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(button).toBeEnabled());
      expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument();
    });
  });

  describe('idempotency key across a reload', () => {
    const busy = () => errorResponse(503, 'SERVICE_BUSY', 'The service is busy, please try again');

    /** First create fails with `failure`, the page is reloaded, the next create succeeds. */
    async function failThenReload(failure: () => Response | Promise<Response>) {
      let attempts = 0;
      const calls = stubApi((call) => {
        if (!isCreate(call)) return undefined;
        attempts += 1;
        return attempts === 1 ? failure() : jsonResponse(201, order({ id: 'order-777' }));
      });
      const first = renderCheckout(LAMP);
      await userEvent.click(await placeOrderButton());
      await screen.findByRole('alert');

      // The answer was lost; the server may have created the order. Reload.
      first.unmount();
      renderCheckout();
      return calls;
    }

    it('sends the SAME key again after a 503 and a reload', async () => {
      const calls = await failThenReload(busy);

      await userEvent.click(await placeOrderButton());
      expect(await screen.findByText('Order page order-777')).toBeInTheDocument();

      const creates = calls.filter(isCreate);
      expect(creates).toHaveLength(2);
      expect(keyOf(creates[0])).toBeTruthy();
      expect(keyOf(creates[1])).toBe(keyOf(creates[0]));
    });

    it('sends the SAME key again after a network error and a reload', async () => {
      const calls = await failThenReload(() => Promise.reject(new TypeError('Failed to fetch')));

      await userEvent.click(await placeOrderButton());
      expect(await screen.findByText('Order page order-777')).toBeInTheDocument();

      const creates = calls.filter(isCreate);
      expect(keyOf(creates[0])).toBeTruthy();
      expect(keyOf(creates[1])).toBe(keyOf(creates[0]));
    });

    it('uses a NEW key after the reload when the basket was changed', async () => {
      const calls = await failThenReload(busy);

      await userEvent.click(
        await screen.findByRole('button', { name: 'Decrease quantity of Desk Lamp' }),
      );
      await userEvent.click(await placeOrderButton());
      expect(await screen.findByText('Order page order-777')).toBeInTheDocument();

      const creates = calls.filter(isCreate);
      expect(keyOf(creates[1])).toBeTruthy();
      expect(keyOf(creates[1])).not.toBe(keyOf(creates[0]));
    });

    it('forgets the stored keys once the order is created', async () => {
      const calls = await failThenReload(busy);
      expect(window.sessionStorage.getItem(ORDER_KEYS_KEY)).toContain(
        keyOf(calls.find(isCreate)) ?? 'no key sent',
      );

      await userEvent.click(await placeOrderButton());
      expect(await screen.findByText('Order page order-777')).toBeInTheDocument();

      expect(window.sessionStorage.getItem(ORDER_KEYS_KEY)).toBeNull();
    });
  });
});
