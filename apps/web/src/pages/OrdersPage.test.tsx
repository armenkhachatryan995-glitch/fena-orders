import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../api/hooks';
import type { OrderList, OrderSummary } from '../api/types';
import { SessionProvider } from '../lib/session';
import { type RecordedCall, jsonResponse, stubFetch } from '../test/fetch';
import { ALICE } from '../test/fixtures';
import { OrdersPage } from './OrdersPage';

afterEach(() => vi.unstubAllGlobals());

const PAGE_SIZE = 10;

function summary(index: number): OrderSummary {
  return {
    id: `${String(index).padStart(8, '0')}-9a4d-4e6f-8b7a-1c2d3e4f5a6b`,
    createdAt: '2026-12-04T10:00:00.000Z',
    totalMinor: 1000 + index,
    currency: 'GBP',
    status: 'open',
    paymentStatus: 'pending',
    paymentDeadlinePassed: false,
    itemCount: 1,
    lineCount: 1,
  };
}

/** What the API answers for `page` when the customer has `total` orders. */
function listPage(page: number, total: number): OrderList {
  const first = (page - 1) * PAGE_SIZE;
  const count = Math.max(Math.min(total - first, PAGE_SIZE), 0);
  return {
    data: Array.from({ length: count }, (_, offset) => summary(first + offset + 1)),
    meta: { page, pageSize: PAGE_SIZE, total },
  };
}

const isList = (call: RecordedCall) => call.path.startsWith('/orders?');
const pageOf = (call: RecordedCall) =>
  Number(new URLSearchParams(call.path.split('?')[1]).get('page'));

/** The API for a customer with `total` orders. */
function stubOrders(total: number): RecordedCall[] {
  return stubFetch((call) => {
    if (call.path.startsWith('/customers/lookup')) return jsonResponse(200, ALICE);
    if (isList(call)) return jsonResponse(200, listPage(pageOf(call), total));
    throw new Error(`Unexpected request: ${call.method} ${call.path}`);
  });
}

function ShowUrl() {
  const { pathname, search } = useLocation();
  return <p data-testid="url">{pathname + search}</p>;
}

function renderOrders(url: string) {
  window.sessionStorage.setItem('fena.email', JSON.stringify(ALICE.email));
  render(
    <QueryClientProvider client={createQueryClient()}>
      <SessionProvider>
        <MemoryRouter
          initialEntries={[url]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <ShowUrl />
          <Routes>
            <Route path="/orders" element={<OrdersPage />} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const url = () => screen.getByTestId('url').textContent;

describe('OrdersPage', () => {
  it('lists the orders of the customer with the amounts the server sent', async () => {
    const calls = stubOrders(2);
    renderOrders('/orders');

    expect(await screen.findByText('2 orders for Alice Carter')).toBeInTheDocument();
    expect(calls.find(isList)?.path).toBe('/orders?email=alice%40example.test&page=1');
    expect(rows()).toHaveLength(2);
    expect(within(rows()[0] as HTMLElement).getByText('£10.01')).toBeInTheDocument();
    expect(
      within(rows()[0] as HTMLElement).getByRole('link', { name: '00000001' }),
    ).toHaveAttribute('href', '/orders/00000001-9a4d-4e6f-8b7a-1c2d3e4f5a6b');
    // One page: nothing to page through.
    expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
  });

  it('counts units under Items, and names the products when there are several', async () => {
    stubFetch((call) => {
      if (call.path.startsWith('/customers/lookup')) return jsonResponse(200, ALICE);
      // 3 cables and a table: 4 items in 2 lines.
      const order = { ...summary(1), itemCount: 4, lineCount: 2 };
      return jsonResponse(200, { data: [order], meta: { page: 1, pageSize: PAGE_SIZE, total: 1 } });
    });
    renderOrders('/orders');

    expect(await screen.findByText('1 order for Alice Carter')).toBeInTheDocument();
    const items = within(rows()[0] as HTMLElement).getByRole('cell', { name: /products/ });
    expect(items).toHaveTextContent('4 (2 products)');
  });

  it('shows an overdue pending order as "Expired, updating…", as the order page does', async () => {
    stubFetch((call) => {
      if (call.path.startsWith('/customers/lookup')) return jsonResponse(200, ALICE);
      const overdue = { ...summary(1), paymentDeadlinePassed: true };
      return jsonResponse(200, {
        data: [overdue],
        meta: { page: 1, pageSize: PAGE_SIZE, total: 1 },
      });
    });
    renderOrders('/orders');

    expect(await screen.findByText('Expired, updating…')).toBeInTheDocument();
    expect(screen.queryByText('Awaiting payment')).not.toBeInTheDocument();
  });

  it('says so when there are no orders yet', async () => {
    stubOrders(0);
    renderOrders('/orders');

    expect(await screen.findByRole('heading', { name: 'No orders yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /shop/i })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('asks the server for the next and the previous page and keeps the page in the URL', async () => {
    const calls = stubOrders(15);
    renderOrders('/orders');
    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));

    expect(await screen.findByText('Page 2 of 2')).toBeInTheDocument();
    expect(calls.filter(isList).map(pageOf)).toEqual([1, 2]);
    expect(url()).toBe('/orders?page=2');
    expect(rows()).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    // The new rows start at the heading: that is where focus goes.
    expect(screen.getByRole('heading', { name: 'My orders' })).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));

    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument();
    expect(url()).toBe('/orders?page=1');
    expect(rows()).toHaveLength(10);
  });

  it('goes to the last page when the URL asks for a page beyond it', async () => {
    const calls = stubOrders(15);
    renderOrders('/orders?page=99');

    expect(await screen.findByText('Page 2 of 2')).toBeInTheDocument();
    expect(url()).toBe('/orders?page=2');
    expect(calls.filter(isList).map(pageOf)).toEqual([99, 2]);
    expect(rows()).toHaveLength(5);
    expect(screen.queryByText(/Page 99/)).not.toBeInTheDocument();
  });

  it.each(['abc', '0', '-3', '1.5', ''])(
    'treats ?page=%s as the first page and corrects the URL',
    async (page) => {
      const calls = stubOrders(15);
      renderOrders(`/orders?page=${page}`);

      expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument();
      await waitFor(() => expect(url()).toBe('/orders'));
      expect(calls.filter(isList).map(pageOf)).toEqual([1]);
    },
  );
});
