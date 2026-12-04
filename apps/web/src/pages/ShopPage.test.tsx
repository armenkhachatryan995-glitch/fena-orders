import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../api/hooks';
import type { Product } from '../api/types';
import { SessionProvider } from '../lib/session';
import { type RecordedCall, errorResponse, jsonResponse, stubFetch } from '../test/fetch';
import { ALICE, PRODUCTS } from '../test/fixtures';
import { ShopPage } from './ShopPage';

afterEach(() => vi.unstubAllGlobals());

const [LAMP] = PRODUCTS.products as [Product];
const SOLD_OUT: Product = {
  ...LAMP,
  id: 'prod_soldout_monitor',
  name: 'Monitor',
  inStock: 0,
  orderable: false,
  reason: 'OUT_OF_STOCK',
};
const EURO_ONLY: Product = {
  ...LAMP,
  id: 'prod_eu_adapter',
  name: 'EU Adapter',
  priceMinor: null,
  orderable: false,
  reason: 'PRODUCT_NOT_AVAILABLE_IN_CURRENCY',
};

function renderShop(email?: string) {
  if (email) window.sessionStorage.setItem('fena.email', JSON.stringify(email));
  render(
    <QueryClientProvider client={createQueryClient()}>
      <SessionProvider>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <ShopPage />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const isProducts = (call: RecordedCall) => call.path.startsWith('/products');
const card = (name: string) => screen.getByRole('heading', { name }).closest('li') as HTMLElement;

describe('ShopPage', () => {
  it('does not let an unknown email past the email gate', async () => {
    const calls = stubFetch((call) => {
      if (call.path.startsWith('/customers/lookup')) {
        return errorResponse(404, 'CUSTOMER_NOT_FOUND', 'No customer with this email');
      }
      throw new Error(`Unexpected request: ${call.method} ${call.path}`);
    });
    renderShop();

    await userEvent.type(screen.getByLabelText('Email'), 'nobody@example.test');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('No customer with this email');
    // Still at the gate: nothing is stored and no product was asked for.
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
    expect(window.sessionStorage.getItem('fena.email')).toBeNull();
    expect(calls.filter(isProducts)).toHaveLength(0);
  });

  it('shows why a product cannot be ordered and offers no way to add it', async () => {
    stubFetch((call) => {
      if (call.path.startsWith('/customers/lookup')) return jsonResponse(200, ALICE);
      if (isProducts(call)) {
        return jsonResponse(200, { currency: 'GBP', products: [LAMP, SOLD_OUT, EURO_ONLY] });
      }
      throw new Error(`Unexpected request: ${call.method} ${call.path}`);
    });
    renderShop(ALICE.email);

    expect(await screen.findByRole('heading', { name: 'Desk Lamp' })).toBeInTheDocument();
    expect(within(card('Desk Lamp')).getByText('£24.50')).toBeInTheDocument();
    expect(within(card('Desk Lamp')).getByRole('button', { name: /Add/ })).toBeEnabled();

    expect(within(card('Monitor')).getByText('Out of stock')).toBeInTheDocument();
    expect(within(card('Monitor')).getByRole('button', { name: 'Unavailable' })).toBeDisabled();
    expect(within(card('Monitor')).queryByRole('button', { name: /Add/ })).not.toBeInTheDocument();

    expect(within(card('EU Adapter')).getByText('Not sold in GBP')).toBeInTheDocument();
    expect(within(card('EU Adapter')).getByRole('button', { name: 'Unavailable' })).toBeDisabled();
    // No price in this currency: none is shown, not "£0.00".
    expect(within(card('EU Adapter')).queryByText(/£/)).not.toBeInTheDocument();
  });

  it('puts an added product in the basket and links to checkout', async () => {
    stubFetch((call) =>
      call.path.startsWith('/customers/lookup')
        ? jsonResponse(200, ALICE)
        : jsonResponse(200, PRODUCTS),
    );
    renderShop(ALICE.email);

    expect(await screen.findByText(/Your basket is empty/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add Desk Lamp to basket' }));

    expect(screen.getByRole('link', { name: 'Go to checkout' })).toHaveAttribute(
      'href',
      '/checkout',
    );
    expect(
      JSON.parse(window.sessionStorage.getItem(`fena.basket.${ALICE.email}`) ?? 'null'),
    ).toEqual([{ productId: 'prod_desk_lamp', quantity: 1 }]);
  });
});
